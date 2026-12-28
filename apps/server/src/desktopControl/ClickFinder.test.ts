import { describe, expect, it } from "@effect/vitest";
import { SignedHttpError } from "@t3tools/extension-api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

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
) =>
  Layer.succeed(
    SignedHttpClient.SignedHttpClient,
    SignedHttpClient.SignedHttpClient.of({
      baseUrl: Effect.succeed(baseUrl),
      execute: onExecute,
      json: () => Effect.die("unused"),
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
});
