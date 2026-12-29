import type { DesktopClickFinderStatus } from "@t3tools/contracts/desktopControl";
import { requireSettingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ServerSettingsService } from "../serverSettings.ts";
import * as SignedHttpClient from "../signedHttp/SignedHttpClient.ts";

/** A JPEG frame of one display, as sent to the agent and to the click finder. */
export interface Frame {
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

/** Why a description could not become a point, in words for the agent. */
export class ClickFinderError extends Schema.TaggedError<ClickFinderError>()("ClickFinderError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * Holo-3.1 turns "the Send button" into a point on a screenshot. It runs behind an OpenAI-style
 * chat API (docs/internals/19_desktop-control.md), either directly at a configured URL or proxied
 * through the signed-in TruSphere account; its answer is 0–1000 on each axis.
 */
export class ClickFinder extends Context.Service<
  ClickFinder,
  {
    readonly configured: Effect.Effect<boolean>;
    readonly locate: (
      frame: Frame,
      description: string,
      /** Told, while the answer is taking long, that other people's clicks are the reason. */
      onBusy?: (people: number) => Effect.Effect<void>,
    ) => Effect.Effect<{ readonly x: number; readonly y: number }, ClickFinderError>;
    /** Reads a frame ahead of a click so the click finds it cached. Never fails or waits long. */
    readonly prefetch: (frame: Frame) => Effect.Effect<void>;
    /** Never fails: a TruSphere that cannot be asked is `unreachable`. */
    readonly status: Effect.Effect<DesktopClickFinderStatus>;
  }
>()("t3/desktopControl/ClickFinder") {}

export const TRUSPHERE_CLICK_FINDER_PATH = "/api/v1/trucode/click-finder/v1/chat/completions";
const TRUSPHERE_CLICK_FINDER_STATUS_PATH = "/api/v1/trucode/click-finder/availability";

// H Company's grounding prompt and schema for Holo-3.1; the full schema gives cleaner JSON than
// a short one.
const SCHEMA = JSON.stringify({
  properties: {
    x: {
      description: "X coordinate as integer in [0, 1000]",
      maximum: 1000,
      minimum: 0,
      title: "X",
      type: "integer",
    },
    y: {
      description: "Y coordinate as integer in [0, 1000]",
      maximum: 1000,
      minimum: 0,
      title: "Y",
      type: "integer",
    },
  },
  required: ["x", "y"],
  title: "VisualLocalizerOutput",
  type: "object",
});
const PROMPT = `Localize an element on the GUI image according to the provided target and output a click position.\n * You must output a valid JSON following the format: ${SCHEMA}\n Your target is:\n`;

const isClickFinderError = Schema.is(ClickFinderError);

const body = (frame: Frame, target: string, prefetch: boolean) => ({
  model: "holo-3.1",
  temperature: 0,
  max_tokens: 48,
  chat_template_kwargs: { enable_thinking: false },
  ...(prefetch ? { truhub_prefetch: true } : {}),
  messages: [
    {
      role: "user",
      content: [
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${frame.data}` } },
        { type: "text", text: PROMPT + target },
      ],
    },
  ],
});

/** Holo's x and y, even from slightly broken JSON such as `{"x":197, 48}`. */
export const parsePoint = (text: string): { x: number; y: number } | undefined => {
  const named = /"?x"?\s*[:=]\s*(\d+(?:\.\d+)?)[\s\S]*?"?y"?\s*[:=]\s*(\d+(?:\.\d+)?)/i.exec(text);
  const numbers = named ? [named[1], named[2]] : (text.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 2);
  if (numbers.length < 2) return undefined;
  const [x, y] = numbers.map(Number) as [number, number];
  return x >= 0 && x <= 1000 && y >= 0 && y <= 1000 ? { x, y } : undefined;
};

const Completion = Schema.Struct({
  choices: Schema.NonEmptyArray(
    Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) }),
  ),
});
const decodeCompletion = Schema.decodeUnknownEffect(Completion);
const decodeCompletionJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Completion));

const Availability = Schema.Struct({
  data: Schema.Struct({
    available: Schema.Boolean,
    usage: Schema.optional(Schema.Struct({ people: Schema.Int, waiting: Schema.Int })),
  }),
});
const decodeBusyRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.Literal("CLICK_FINDER_BUSY") })),
);

const STATUS_TIMEOUT_MS = 5_000;
/** An unhurried click has its answer by now, so one that has not may be waiting in line. */
const BUSY_CHECK_AFTER = Duration.seconds(1);
const BUSY_CHECK_EVERY = Duration.seconds(2);
const LOCATE_TIMEOUT = Duration.seconds(30);
const PREFETCH_TIMEOUT = Duration.seconds(15);
const LOCATE_TIMEOUT_MS = 30_000;
const PREFETCH_TIMEOUT_MS = 15_000;
const textDecoder = new TextDecoder();

type ClickFinderTarget =
  | { readonly kind: "direct"; readonly url: string; readonly key: string }
  | { readonly kind: "trusphere"; readonly client: SignedHttpClient.SignedHttpClient["Service"] };

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const settings = yield* ServerSettingsService;
  const signedHttp = yield* Effect.serviceOption(SignedHttpClient.SignedHttpClient);

  const endpoint: Effect.Effect<ClickFinderTarget | undefined> = Effect.gen(function* () {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (Option.isNone(current)) return undefined;

    // A configured direct URL always wins over the TruSphere proxy.
    const url = current.value.desktopControlClickFinderUrl.trim().replace(/\/+$/, "");
    if (url !== "" && URL.canParse(url)) {
      const key = yield* requireSettingsSecretLiteral(
        current.value.desktopControlClickFinderKey,
        current.value.secretProviders,
      ).pipe(Effect.orElseSucceed(() => ""));
      return { kind: "direct", url: `${url}/v1/chat/completions`, key } as const;
    }

    if (current.value.desktopControlClickFinderViaTruSphere && Option.isSome(signedHttp)) {
      const base = yield* signedHttp.value.baseUrl.pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(base)) {
        return { kind: "trusphere", client: signedHttp.value } as const;
      }
    }

    return undefined;
  });

  const postDirect = (target: { readonly url: string; readonly key: string }, payload: unknown) =>
    HttpClientRequest.post(target.url).pipe(
      HttpClientRequest.acceptJson,
      target.key === "" ? (request) => request : HttpClientRequest.bearerToken(target.key),
      HttpClientRequest.bodyJsonUnsafe(payload),
      http.execute,
      // A redirect could carry the key to another host.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    );

  const postTruSphere = (
    client: SignedHttpClient.SignedHttpClient["Service"],
    payload: unknown,
    timeoutMillis: number,
  ) =>
    client.execute({
      method: "POST",
      path: TRUSPHERE_CLICK_FINDER_PATH,
      json: payload,
      timeoutMillis,
      label: "tandem-click-finder",
    });

  const configured = endpoint.pipe(Effect.map((target) => target !== undefined));

  const statusFrom = (client: SignedHttpClient.SignedHttpClient["Service"]) =>
    client
      .json(
        {
          method: "GET",
          path: TRUSPHERE_CLICK_FINDER_STATUS_PATH,
          timeoutMillis: STATUS_TIMEOUT_MS,
          label: "tandem-click-finder",
        },
        Availability,
      )
      .pipe(
        Effect.map(({ data }): DesktopClickFinderStatus => {
          if (!data.available) return { state: "offline" };
          return { state: "online", people: 0, waiting: 0, ...data.usage };
        }),
        Effect.orElseSucceed((): DesktopClickFinderStatus => ({ state: "unreachable" })),
      );

  const status = endpoint.pipe(
    Effect.flatMap((target): Effect.Effect<DesktopClickFinderStatus> => {
      if (target === undefined) return Effect.succeed({ state: "off" });
      return target.kind === "direct"
        ? Effect.succeed({ state: "direct" })
        : statusFrom(target.client);
    }),
  );

  const locate = Effect.fn("ClickFinder.locate")(function* (
    frame: Frame,
    description: string,
    onBusy: (people: number) => Effect.Effect<void> = () => Effect.void,
  ) {
    const target = yield* endpoint;
    if (target === undefined) {
      return yield* new ClickFinderError({
        reason:
          "Clicking by description needs a click finder, which the user sets up in The Hub Settings → Tandem. Use X Y instead.",
      });
    }
    const failed = (why: string) =>
      new ClickFinderError({ reason: `The click finder ${why}. Use X Y instead.` });
    const payload = body(frame, description, false);

    let completion: typeof Completion.Type;
    if (target.kind === "direct") {
      const response = yield* postDirect(target, payload).pipe(
        Effect.timeoutOrElse({
          duration: LOCATE_TIMEOUT,
          orElse: () => Effect.fail(failed("took too long")),
        }),
        Effect.mapError((error) =>
          isClickFinderError(error) ? error : failed("could not be reached"),
        ),
      );
      if (response.status === 401 || response.status === 403) {
        return yield* failed("refused The Hub's key");
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* failed(`answered ${response.status}`);
      }
      completion = yield* response.json.pipe(
        Effect.flatMap(decodeCompletion),
        Effect.mapError(() => failed("answered in a form The Hub does not read")),
      );
    } else {
      // One person's own lookups can queue behind each other; that is not other people's doing.
      const watchBusy = Effect.gen(function* () {
        yield* Effect.sleep(BUSY_CHECK_AFTER);
        while (true) {
          const now = yield* statusFrom(target.client);
          if (now.state === "online" && now.people > 1 && now.waiting > 0) {
            yield* onBusy(now.people);
          }
          yield* Effect.sleep(BUSY_CHECK_EVERY);
        }
      });
      const response = yield* postTruSphere(target.client, payload, LOCATE_TIMEOUT_MS).pipe(
        Effect.raceFirst(watchBusy),
        Effect.timeoutOrElse({
          duration: LOCATE_TIMEOUT,
          orElse: () => Effect.fail(failed("took too long")),
        }),
        Effect.mapError((error) => {
          if (isClickFinderError(error)) return error;
          if (error.reason === "sign-in-required") {
            return failed("refused The Hub's TruSphere sign-in");
          }
          if (error.reason === "not-configured") {
            return failed("needs a TruSphere sign-in");
          }
          return failed("could not be reached");
        }),
      );
      if (response.status === 401 || response.status === 403) {
        return yield* failed("refused The Hub's TruSphere sign-in");
      }
      if (
        response.status === 429 &&
        Option.isSome(decodeBusyRefusal(textDecoder.decode(response.body)))
      ) {
        return yield* new ClickFinderError({
          reason:
            "The click finder is busy with other people's clicks, and this one waited too long for its turn. It is not broken: tell the user it is busy, then try again or use X Y.",
        });
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* failed(`answered ${response.status}`);
      }
      completion = yield* decodeCompletionJson(textDecoder.decode(response.body)).pipe(
        Effect.mapError(() => failed("answered in a form The Hub does not read")),
      );
    }

    const text = completion.choices[0].message.content ?? "";
    const point = parsePoint(text);
    if (point === undefined) return yield* failed(`gave no point (it said "${text.slice(0, 80)}")`);
    return point;
  });

  const prefetch = (frame: Frame): Effect.Effect<void> =>
    endpoint.pipe(
      Effect.flatMap((target): Effect.Effect<void> => {
        if (target === undefined) return Effect.void;
        const payload = body(frame, "", true);
        if (target.kind === "direct") {
          return postDirect(target, payload).pipe(Effect.timeout(PREFETCH_TIMEOUT), Effect.ignore);
        }
        return postTruSphere(target.client, payload, PREFETCH_TIMEOUT_MS).pipe(
          Effect.timeout(PREFETCH_TIMEOUT),
          Effect.ignore,
        );
      }),
    );

  return ClickFinder.of({ configured, locate, prefetch, status });
});

export const layer = Layer.effect(ClickFinder, make).pipe(Layer.provide(FetchHttpClient.layer));

/** For Settings; a server built without the click finder (tests, the CLI) answers that it is off. */
export const statusOf = (
  finder: Option.Option<ClickFinder["Service"]>,
): Effect.Effect<DesktopClickFinderStatus> =>
  Option.match(finder, {
    onNone: () => Effect.succeed({ state: "off" }),
    onSome: (found) => found.status,
  });
