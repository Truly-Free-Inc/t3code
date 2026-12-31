import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { sha256 } from "@noble/hashes/sha2";
import { it } from "@effect/vitest";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { expect } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as KevBinding from "../bots/KevBinding.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TEAM_RELAY_KEY_SECRET } from "../teamRelay/nip98.ts";
import * as TandemVoice from "./TandemVoice.ts";

const TRUSPHERE_BASE = "https://trusphere.example.test";
const RELAY_KEY = sha256(new TextEncoder().encode("tandem-voice-orpheus-test-key"));

const runOrpheus = <A, E>(
  options: {
    readonly truSphereUrl?: string;
    readonly bound?: boolean;
    readonly reply: (request: {
      readonly url: string;
      readonly method: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }) => Response;
  },
  body: (input: {
    readonly voice: TandemVoice.TandemVoice["Service"];
    readonly binding: KevBinding.KevBinding["Service"];
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const httpLayer = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.url.endsWith("/api/v1/kev/bind")) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                success: true,
                data: { bindingToken: "bind-token", expiresIn: 3600 },
              }),
            );
          }
          const raw = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
          return HttpClientResponse.fromWeb(
            request,
            options.reply({
              url: request.url,
              method: request.method,
              headers: request.headers,
              body: new TextDecoder().decode(raw),
            }),
          );
        }),
      ),
    );
    const settingsLayer = ServerSettingsService.layerTest({
      teamRelayTruSphereUrl: options.truSphereUrl ?? TRUSPHERE_BASE,
    });
    const secretsLayer = ServerSecretStore.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-tandem-orpheus-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const bindingLayer = KevBinding.layer.pipe(
      Layer.provide(httpLayer),
      Layer.provideMerge(Layer.mergeAll(settingsLayer, secretsLayer)),
    );
    const fullLayer = TandemVoice.layerTest({ installed: false }).pipe(
      Layer.provideMerge(bindingLayer),
      Layer.provide(httpLayer),
    );
    return yield* Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const binding = yield* KevBinding.KevBinding;
      if (options.bound !== false) {
        yield* secrets.set(TEAM_RELAY_KEY_SECRET, RELAY_KEY);
        yield* binding.bind("google-id-token");
      }
      return yield* body({
        voice: yield* TandemVoice.TandemVoice,
        binding,
      });
    }).pipe(Effect.provide(fullLayer));
  });

const run = <A, E>(
  options: {
    readonly installed?: boolean;
    readonly settings?: Partial<ServerSettings>;
    readonly platform?: NodeJS.Platform;
  },
  body: (input: {
    readonly voice: TandemVoice.TandemVoice["Service"];
    readonly settings: ServerSettingsService["Service"];
    readonly downloads: Deferred.Deferred<string>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const downloads = yield* Deferred.make<string>();
    return yield* Effect.gen(function* () {
      return yield* body({
        voice: yield* TandemVoice.TandemVoice,
        settings: yield* ServerSettingsService,
        downloads,
      });
    }).pipe(
      Effect.provide(
        TandemVoice.layerTest({
          installed: options.installed ?? false,
          download: (modelId) => Deferred.succeed(downloads, modelId).pipe(Effect.asVoid),
          ...(options.platform === undefined ? {} : { platform: options.platform }),
        }).pipe(Layer.provideMerge(ServerSettingsService.layerTest(options.settings ?? {}))),
      ),
    );
  });

it.effect("reports the untouched defaults: shown only, Apple, Heart, normal speed", () =>
  run({}, ({ voice }) =>
    Effect.gen(function* () {
      expect(yield* voice.handle({ action: "get" })).toEqual({
        enabled: false,
        engine: "apple",
        voice: "af_heart",
        speed: 1,
        liveVoice: false,
        kokoro: { state: "downloadable", totalBytes: 226_845_969 },
      });
    }),
  ),
);

it.effect("lists Kokoro's English voices, Heart first", () =>
  run({}, ({ voice }) =>
    Effect.gen(function* () {
      const voices = (yield* voice.handle({ action: "list_voices" })).voices ?? [];
      expect(voices[0]).toEqual({
        id: "af_heart",
        name: "Heart",
        accent: "American",
        gender: "female",
      });
      expect(voices.every((entry) => /^[ab][fm]_/.test(entry.id))).toBe(true);
    }),
  ),
);

it.effect("turns spoken replies on and off and saves it", () =>
  run({}, ({ voice, settings }) =>
    Effect.gen(function* () {
      expect((yield* voice.handle({ action: "set_enabled", enabled: true })).enabled).toBe(true);
      expect((yield* settings.getSettings).tandemVoiceReplies).toBe(true);
      expect((yield* voice.handle({ action: "set_enabled", enabled: false })).enabled).toBe(false);
      const missing = yield* voice.handle({ action: "set_enabled" }).pipe(Effect.flip);
      expect(missing.message).toContain("enabled");
    }),
  ),
);

it.effect("picking a Kokoro voice switches to Kokoro and starts its download", () =>
  run({}, ({ voice, settings, downloads }) =>
    Effect.gen(function* () {
      const state = yield* voice.handle({ action: "set_voice", voice: "af_bella", speed: 1.2 });
      expect(state).toMatchObject({ engine: "kokoro", voice: "af_bella", speed: 1.2 });
      expect(yield* Deferred.await(downloads)).toBe("kokoro-82m");
      const saved = yield* settings.getSettings;
      expect([
        saved.tandemVoiceEngine,
        saved.tandemVoiceKokoroVoice,
        saved.tandemVoiceSpeed,
      ]).toEqual(["kokoro", "af_bella", 1.2]);
    }),
  ),
);

it.effect("refuses an unknown voice, a speed out of range, and Apple on Windows", () =>
  Effect.gen(function* () {
    yield* run({}, ({ voice }) =>
      Effect.gen(function* () {
        const unknown = yield* voice
          .handle({ action: "set_voice", voice: "zz_nobody" })
          .pipe(Effect.flip);
        expect(unknown.message).toContain("af_heart");
        const fast = yield* voice.handle({ action: "set_voice", speed: 3 }).pipe(Effect.flip);
        expect(fast.message).toContain("0.7");
      }),
    );
    yield* run({ platform: "win32" }, ({ voice }) =>
      Effect.gen(function* () {
        const apple = yield* voice
          .handle({ action: "set_voice", engine: "apple" })
          .pipe(Effect.flip);
        expect(apple.message).toContain("kokoro");
      }),
    );
  }),
);

it.effect("reads a reply aloud only when asked or when spoken replies are on", () =>
  Effect.gen(function* () {
    yield* run({}, ({ voice }) =>
      Effect.gen(function* () {
        expect(yield* voice.speaker(false)).toBeNull();
        expect(yield* voice.speaker(true)).toEqual({ engine: "apple" });
      }),
    );
    yield* run({ platform: "win32" }, ({ voice }) =>
      Effect.gen(function* () {
        expect(yield* voice.speaker(true)).toBeNull();
      }),
    );
    yield* run(
      {
        installed: true,
        settings: { tandemVoiceReplies: true, tandemVoiceEngine: "kokoro", tandemVoiceSpeed: 1.1 },
      },
      ({ voice }) =>
        Effect.gen(function* () {
          expect(yield* voice.speaker(false)).toEqual({
            engine: "kokoro",
            voice: "af_heart",
            speed: 1.1,
          });
          expect(yield* voice.speaker(false, { voice: "bm_george", speed: 0.9 })).toEqual({
            engine: "kokoro",
            voice: "bm_george",
            speed: 0.9,
          });
        }),
    );
  }),
);

it.effect("while Kokoro downloads, a Mac reply falls back to Apple", () =>
  run(
    { settings: { tandemVoiceReplies: true, tandemVoiceEngine: "kokoro" } },
    ({ voice, downloads }) =>
      Effect.gen(function* () {
        expect(yield* voice.speaker(false)).toEqual({ engine: "apple" });
        expect(yield* Deferred.await(downloads)).toBe("kokoro-82m");
      }),
  ),
);

it.effect("choosing Kokoro in settings starts its download", () =>
  run({}, ({ settings, downloads }) =>
    Effect.gen(function* () {
      yield* settings.updateSettings({ tandemVoiceEngine: "kokoro" });
      expect(yield* Deferred.await(downloads)).toBe("kokoro-82m");
    }),
  ),
);

it.effect("on Windows Kokoro is the voice, so turning replies on starts its download", () =>
  run({ platform: "win32" }, ({ voice, settings, downloads }) =>
    Effect.gen(function* () {
      expect((yield* voice.handle({ action: "get" })).engine).toBe("kokoro");
      yield* settings.updateSettings({ tandemVoiceReplies: true });
      expect(yield* Deferred.await(downloads)).toBe("kokoro-82m");
    }),
  ),
);

it.effect(
  "lists Orpheus voices with leah first and picks Orpheus when given an Orpheus voice",
  () =>
    run({}, ({ voice, settings }) =>
      Effect.gen(function* () {
        const listed = yield* voice.handle({ action: "list_voices" });
        expect(listed.orpheusVoices?.[0]).toEqual({ id: "leah", name: "Leah", gender: "female" });
        expect(listed.orpheusVoices?.map((entry) => entry.id)).toEqual([
          "leah",
          "tara",
          "jess",
          "mia",
          "zoe",
          "leo",
          "dan",
          "zac",
        ]);

        const state = yield* voice.handle({ action: "set_voice", voice: "leo", speed: 1.1 });
        expect(state).toMatchObject({ engine: "orpheus", voice: "leo", speed: 1.1 });
        const saved = yield* settings.getSettings;
        expect([
          saved.tandemVoiceEngine,
          saved.tandemVoiceOrpheusVoice,
          saved.tandemVoiceSpeed,
        ]).toEqual(["orpheus", "leo", 1.1]);
      }),
    ),
);

it.effect("resolves Orpheus speaker on Mac and Windows with offline fallbacks", () =>
  Effect.gen(function* () {
    // Mac with Kokoro installed: fallback prefers Kokoro, then Apple.
    yield* run(
      {
        installed: true,
        settings: {
          tandemVoiceReplies: true,
          tandemVoiceEngine: "orpheus",
          tandemVoiceOrpheusVoice: "leah",
          tandemVoiceKokoroVoice: "af_bella",
          tandemVoiceSpeed: 1.1,
        },
      },
      ({ voice }) =>
        Effect.gen(function* () {
          expect(yield* voice.speaker(false)).toEqual({
            engine: "orpheus",
            voice: "leah",
            speed: 1.1,
            fallbacks: [{ engine: "kokoro", voice: "af_bella", speed: 1.1 }, { engine: "apple" }],
          });
        }),
    );

    // Mac without Kokoro installed: fallback is Apple (does not trigger Kokoro download).
    yield* run(
      {
        installed: false,
        settings: { tandemVoiceReplies: true, tandemVoiceEngine: "orpheus" },
      },
      ({ voice }) =>
        Effect.gen(function* () {
          expect(yield* voice.speaker(false)).toEqual({
            engine: "orpheus",
            voice: "leah",
            speed: 1,
            fallbacks: [{ engine: "apple" }],
          });
        }),
    );

    // Windows with Orpheus chosen: stays Orpheus, falls back to Kokoro only if installed.
    yield* run(
      {
        platform: "win32",
        installed: false,
        settings: { tandemVoiceReplies: true, tandemVoiceEngine: "orpheus" },
      },
      ({ voice }) =>
        Effect.gen(function* () {
          expect((yield* voice.handle({ action: "get" })).engine).toBe("orpheus");
          expect(yield* voice.speaker(false)).toEqual({
            engine: "orpheus",
            voice: "leah",
            speed: 1,
            fallbacks: [],
          });
        }),
    );
  }),
);

it.effect("streams Orpheus PCM chunks cleanly across odd-byte boundaries and signed auth", () =>
  Effect.gen(function* () {
    const sent: Array<{
      readonly url: string;
      readonly method: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }> = [];
    const samples = Int16Array.from([100, -250, 12345, -32000, 777]);
    const raw = new Uint8Array(samples.buffer);
    // Split into odd-length chunks: 3 bytes, 1 byte, 3 bytes, 3 bytes (total 10 bytes = 5 samples).
    const chunks = [
      raw.subarray(0, 3),
      raw.subarray(3, 4),
      raw.subarray(4, 7),
      raw.subarray(7, 10),
    ];

    const collected = yield* runOrpheus(
      {
        reply: (request) => {
          sent.push(request);
          const bodyStream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          });
          return new Response(bodyStream, {
            status: 200,
            headers: {
              "content-type": "audio/pcm; rate=24000; channels=1; encoding=s16le",
              "x-audio-sample-rate": "24000",
            },
          });
        },
      },
      ({ voice }) => Stream.runCollect(voice.orpheus("**Hello** world.", "leah", 1.1)),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${TRUSPHERE_BASE}/api/v1/trucode/tandem-tts/speak`);
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.headers.authorization).toMatch(/^Nostr /);
    expect(sent[0]?.headers["x-kev-binding"]).toBe("bind-token");
    expect(JSON.parse(sent[0]!.body)).toEqual({
      text: "Hello world.",
      voice: "leah",
      speed: 1.1,
    });

    const parts = Array.from(collected);
    expect(parts.every((part) => part.rate === 24_000 && part.pcm.length > 0)).toBe(true);
    const merged = Array.from(parts.flatMap((part) => Array.from(part.pcm)));
    expect(merged).toEqual(Array.from(samples));
  }),
);

it.effect("fails Orpheus synthesis cleanly when the cluster returns 503", () =>
  runOrpheus({ reply: () => new Response("offline", { status: 503 }) }, ({ voice }) =>
    Effect.gen(function* () {
      const error = yield* Stream.runCollect(voice.orpheus("Hi.", "leah", 1)).pipe(Effect.flip);
      expect(error._tag).toBe("DesktopControlUnavailableError");
    }),
  ),
);

it.effect("forgets dead bindings on 401 and refuses Orpheus when signed out", () =>
  Effect.gen(function* () {
    yield* runOrpheus(
      { reply: () => Response.json({ code: "KEV_BINDING_REVOKED" }, { status: 401 }) },
      ({ voice, binding }) =>
        Effect.gen(function* () {
          expect(Option.isSome(yield* binding.account)).toBe(true);
          const err401 = yield* Stream.runCollect(voice.orpheus("Hi.", "leah", 1)).pipe(
            Effect.flip,
          );
          expect(err401._tag).toBe("DesktopControlUnavailableError");
          expect(Option.isNone(yield* binding.account)).toBe(true);
        }),
    );

    let httpCalls = 0;
    yield* runOrpheus(
      {
        truSphereUrl: "",
        bound: false,
        reply: () => {
          httpCalls++;
          return new Response(null);
        },
      },
      ({ voice }) =>
        Effect.gen(function* () {
          const errSignedOut = yield* Stream.runCollect(voice.orpheus("Hi.", "leah", 1)).pipe(
            Effect.flip,
          );
          expect(errSignedOut._tag).toBe("DesktopControlUnavailableError");
          expect(httpCalls).toBe(0);
        }),
    );
  }),
);
