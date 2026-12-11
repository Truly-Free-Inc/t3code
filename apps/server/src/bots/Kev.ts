import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** Long enough for a warm Kev-4B on a laptop; a cold or stuck server costs one sweep this much. */
const KEV_TIMEOUT = Duration.seconds(10);

const Probability = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const KevAnswer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("noul"), noul: Probability }),
  Schema.Struct({ type: Schema.Literal("score"), score: Schema.Finite }),
  Schema.Struct({ type: Schema.Literal("choice"), choice: Schema.String }),
]);

const KevResponse = Schema.Struct({
  answers: Schema.Record(Schema.String, KevAnswer),
});
type KevResponse = typeof KevResponse.Type;

const decodeResponse = Schema.decodeUnknownEffect(KevResponse);

export type KevQuestion =
  | { readonly type: "noul"; readonly instructions: string }
  | {
      readonly type: "score";
      readonly instructions: string;
      readonly criteria: ReadonlyArray<string>;
    }
  | {
      readonly type: "choice";
      readonly instructions: string;
      readonly criteria: Readonly<Record<string, string>>;
    };

export class KevError extends Schema.TaggedError<KevError>()("KevError", {
  /** Where the call failed: the gate audits it as the reason it let the bot through. */
  stage: Schema.Literals(["url", "unreachable", "status", "timeout", "decode"]),
  status: Schema.optional(Schema.Int),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.status === undefined
      ? `The Kev request failed (${this.stage}).`
      : `The Kev server answered with HTTP ${this.status}.`;
  }
}

/** A client for a Kev decision server's System One API (https://github.com/jaredpalmer/kev). */
export class Kev extends Context.Service<
  Kev,
  {
    /** Asks every question about `state` at once; never retries. */
    readonly systemOne: (input: {
      /** The full System One URL. */
      readonly endpoint: string;
      readonly apiKey: string;
      readonly model: string;
      readonly state: string;
      readonly questions: Readonly<Record<string, KevQuestion>>;
    }) => Effect.Effect<KevResponse, KevError>;
  }
>()("t3/bots/Kev") {}

/** The System One endpoint of a Kev server at `base`, as `kev.serve` serves it. */
export const kevServerEndpoint = (base: string) =>
  `${base.trim().replace(/\/+$/u, "")}/v1/systemone`;

const checkedUrl = (endpoint: string) =>
  Effect.try({
    try: () => {
      const url = new URL(endpoint);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("not http");
      return url.toString();
    },
    catch: (cause) => new KevError({ stage: "url", cause }),
  });

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;

  const systemOne: Kev["Service"]["systemOne"] = Effect.fn("Kev.systemOne")(function* (input) {
    const endpoint = yield* checkedUrl(input.endpoint);
    const request = HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.acceptJson,
      input.apiKey === ""
        ? (request) => request
        : HttpClientRequest.setHeader("Authorization", `Bearer ${input.apiKey}`),
      HttpClientRequest.bodyJsonUnsafe({
        state: input.state,
        model: input.model,
        questions: input.questions,
      }),
    );
    const body = yield* http.execute(request).pipe(
      Effect.mapError((cause) => new KevError({ stage: "unreachable", cause })),
      Effect.flatMap((response) =>
        HttpClientResponse.filterStatusOk(response).pipe(
          Effect.mapError(
            (cause) => new KevError({ stage: "status", status: response.status, cause }),
          ),
        ),
      ),
      Effect.flatMap((response) =>
        response.json.pipe(Effect.mapError((cause) => new KevError({ stage: "decode", cause }))),
      ),
      // A redirect could carry the key to another host.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeoutOrElse({
        duration: KEV_TIMEOUT,
        orElse: () => Effect.fail(new KevError({ stage: "timeout" })),
      }),
    );
    return yield* decodeResponse(body).pipe(
      Effect.mapError((cause) => new KevError({ stage: "decode", cause })),
    );
  });

  return Kev.of({ systemOne });
});

export const layer = Layer.effect(Kev, make);
