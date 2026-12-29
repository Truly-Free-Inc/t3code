import { describe, expect, it } from "@effect/vitest";
import { SignedHttpError } from "@t3tools/extension-api";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { ServerSettingsService } from "../serverSettings.ts";
import * as SignedHttpClient from "../signedHttp/SignedHttpClient.ts";
import { ClickFinder, layer, parsePoint, TRUSPHERE_CLICK_FINDER_PATH } from "./ClickFinder.ts";

const SAMPLE_FRAME = { data: "dGVzdA==", width: 1568, height: 656 } as const;
const encoder = new TextEncoder();

const makeSignedClient = (
  baseUrl: Option.Option<string>,
  onExecute: (
    request: Parameters<SignedHttpClient.SignedHttpClient["Service"]["execute"]>[0],
  ) => ReturnType<SignedHttpClient.SignedHttpClient["Service"]["execute"]>,
  availability: () => unknown = () => undefined,
) =>
  Layer.succeed(
    SignedHttpClient.SignedHttpClient,
    SignedHttpClient.SignedHttpClient.of({
      baseUrl: Effect.succeed(baseUrl),
      execute: onExecute,
      json: (_request, schema) =>
        Schema.decodeUnknownEffect(schema as Schema.Decoder<never>)(availability()).pipe(
          Effect.tapError(Effect.logDebug),
          Effect.mapError(
            () => new SignedHttpError({ reason: "invalid-response", message: "Unexpected shape" }),
          ),
        ),
    }),
  );

describe("parsePoint", () => {
  it("reads Holo's point from clean, loose and broken answers", () => {
    expect(parsePoint('{"x": 197, "y": 48}')).toEqual({ x: 197, y: 48 });
    expect(parsePoint("```json\n{ x: 12, y: 999 }\n```")).toEqual({ x: 12, y: 999 });
    expect(parsePoint('{"x":197, 48}')).toEqual({ x: 197, y: 48 });
    expect(parsePoint("nothing here")).toBeUndefined();
    expect(parsePoint('{"x": 1200, "y": 5}')).toBeUndefined();
  });
});

describe("ClickFinder routing", () => {
  it.effect("uses the signed-in TruSphere proxy by default when no custom URL is set", () =>
    Effect.gen(function* () {
      const seenPaths: Array<string> = [];
      const seenPrefetch: Array<boolean> = [];
      const signedLayer = makeSignedClient(Option.some("https://api.trusphere.test"), (req) => {
        seenPaths.push(req.path);
        const body = req.json as { truhub_prefetch?: boolean };
        seenPrefetch.push(Boolean(body.truhub_prefetch));
        return Effect.succeed({
          status: 200,
          headers: {},
          body: encoder.encode(
            JSON.stringify({ choices: [{ message: { content: '{"x": 321, "y": 654}' } }] }),
          ),
        });
      });

      const testLayer = layer.pipe(
        Layer.provide(ServerSettingsService.layerTest({})),
        Layer.provide(signedLayer),
      );

      const { isConfigured, point } = yield* Effect.gen(function* () {
        const finder = yield* ClickFinder;
        const isConfigured = yield* finder.configured;
        yield* finder.prefetch(SAMPLE_FRAME);
        const point = yield* finder.locate(SAMPLE_FRAME, "the Send button");
        return { isConfigured, point };
      }).pipe(Effect.provide(testLayer));

      expect(isConfigured).toBe(true);
      expect(point).toEqual({ x: 321, y: 654 });
      expect(seenPaths).toEqual([TRUSPHERE_CLICK_FINDER_PATH, TRUSPHERE_CLICK_FINDER_PATH]);
      expect(seenPrefetch).toEqual([true, false]);
    }),
  );

  it.effect(
    "disables the TruSphere proxy when desktopControlClickFinderViaTruSphere is false",
    () =>
      Effect.gen(function* () {
        const signedLayer = makeSignedClient(Option.some("https://api.trusphere.test"), () =>
          Effect.die("should not call TruSphere when toggle is off"),
        );
        const testLayer = layer.pipe(
          Layer.provide(
            ServerSettingsService.layerTest({ desktopControlClickFinderViaTruSphere: false }),
          ),
          Layer.provide(signedLayer),
        );

        const isConfigured = yield* Effect.gen(function* () {
          return yield* (yield* ClickFinder).configured;
        }).pipe(Effect.provide(testLayer));

        expect(isConfigured).toBe(false);
      }),
  );

  it.effect("prefers a configured direct URL over the TruSphere proxy", () =>
    Effect.gen(function* () {
      const signedLayer = makeSignedClient(Option.some("https://api.trusphere.test"), () =>
        Effect.die("direct URL must take precedence over TruSphere"),
      );
      const testLayer = layer.pipe(
        Layer.provide(
          ServerSettingsService.layerTest({
            desktopControlClickFinderUrl: "http://127.0.0.1:1",
            desktopControlClickFinderViaTruSphere: true,
          }),
        ),
        Layer.provide(signedLayer),
      );

      const result = yield* Effect.gen(function* () {
        const finder = yield* ClickFinder;
        expect(yield* finder.configured).toBe(true);
        return yield* Effect.exit(finder.locate(SAMPLE_FRAME, "the Send button"));
      }).pipe(Effect.provide(testLayer));

      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect("maps TruSphere sign-in errors to a clear ClickFinderError", () =>
    Effect.gen(function* () {
      const signedLayer = makeSignedClient(Option.some("https://api.trusphere.test"), () =>
        Effect.fail(
          new SignedHttpError({
            reason: "sign-in-required",
            message: "Sign in again",
            status: 401,
          }),
        ),
      );
      const testLayer = layer.pipe(
        Layer.provide(ServerSettingsService.layerTest({})),
        Layer.provide(signedLayer),
      );

      const err = yield* Effect.gen(function* () {
        return yield* Effect.flip((yield* ClickFinder).locate(SAMPLE_FRAME, "the Send button"));
      }).pipe(Effect.provide(testLayer));

      expect(err.reason).toContain("refused The Hub's TruSphere sign-in");
    }),
  );

  const usage = (people: number, waiting: number) => ({
    success: true,
    data: { available: true, usage: { people, waiting } },
  });
  const withTruSphere = (signedLayer: ReturnType<typeof makeSignedClient>) =>
    layer.pipe(Layer.provide(ServerSettingsService.layerTest({})), Layer.provide(signedLayer));

  it.effect("tells a click that waits on other people, and only then", () =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<void>();
      let now = usage(1, 1);
      const signedLayer = makeSignedClient(
        Option.some("https://api.trusphere.test"),
        () =>
          Deferred.await(answer).pipe(
            Effect.as({
              status: 200,
              headers: {},
              body: encoder.encode('{"choices":[{"message":{"content":"{\\"x\\":1,\\"y\\":2}"}}]}'),
            }),
          ),
        () => now,
      );
      yield* Effect.gen(function* () {
        const told: Array<number> = [];
        const click = yield* (yield* ClickFinder)
          .locate(SAMPLE_FRAME, "the Send button", (people) => Effect.sync(() => told.push(people)))
          .pipe(Effect.forkChild);
        // Behind this person's own lookup: nobody else to blame.
        yield* TestClock.adjust("1 second");
        expect(told).toEqual([]);
        now = usage(3, 2);
        yield* TestClock.adjust("2 seconds");
        expect(told).toEqual([3]);
        yield* Deferred.succeed(answer, undefined);
        expect(yield* Fiber.join(click)).toEqual({ x: 1, y: 2 });
      }).pipe(Effect.provide(withTruSphere(signedLayer)));
    }),
  );

  it.effect("says a click that waited too long was busy, not broken", () =>
    Effect.gen(function* () {
      const signedLayer = makeSignedClient(Option.some("https://api.trusphere.test"), () =>
        Effect.succeed({
          status: 429,
          headers: {},
          body: encoder.encode('{"success":false,"code":"CLICK_FINDER_BUSY"}'),
        }),
      );
      const error = yield* Effect.gen(function* () {
        return yield* Effect.flip((yield* ClickFinder).locate(SAMPLE_FRAME, "the Send button"));
      }).pipe(Effect.provide(withTruSphere(signedLayer)));
      expect(error.reason).toContain("busy with other people's clicks");
    }),
  );

  it.effect("reports how many people are on it, or why it can't", () =>
    Effect.gen(function* () {
      let body: unknown = usage(3, 1);
      const signedLayer = makeSignedClient(
        Option.some("https://api.trusphere.test"),
        () => Effect.die("status never sends a frame"),
        () => body,
      );
      yield* Effect.gen(function* () {
        const { status } = yield* ClickFinder;
        expect(yield* status).toEqual({ state: "online", people: 3, waiting: 1 });
        body = { success: true, data: { available: false, reason: "worker_offline" } };
        expect(yield* status).toEqual({ state: "offline" });
        body = "not what TruSphere sends";
        expect(yield* status).toEqual({ state: "unreachable" });
      }).pipe(Effect.provide(withTruSphere(signedLayer)));
    }),
  );
});
