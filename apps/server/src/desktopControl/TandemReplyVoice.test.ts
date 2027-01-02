import { it } from "@effect/vitest";
import { DesktopControlUnavailableError } from "@t3tools/contracts/desktopControl";
import { SpeechSynthesisError } from "@t3tools/contracts/readAloud";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import { staysLocal } from "../telemetry/tandemEvents.ts";
import * as TandemTelemetry from "../telemetry/TandemTelemetry.ts";
import { makeReplyVoice } from "./TandemReplyVoice.ts";
import type * as TandemVoice from "./TandemVoice.ts";

const piece = (n: number) => ({ pcm: Int16Array.from([n]), rate: 24_000 });

const setup = (
  speaker: TandemVoice.ReplySpeaker | null,
  kokoro: (text: string) => Stream.Stream<TandemVoice.KokoroAudio, SpeechSynthesisError>,
  orpheus: (
    text: string,
  ) => Stream.Stream<TandemVoice.KokoroAudio, DesktopControlUnavailableError> = () => Stream.empty,
) =>
  Effect.gen(function* () {
    const played: Array<{ sample: number; first: boolean }> = [];
    const spoken: Array<string> = [];
    const events: Parameters<typeof TandemTelemetry.layerTest>[0] = [];
    const reply = yield* makeReplyVoice({
      speaker: () => Effect.succeed(speaker),
      kokoro: (text) => kokoro(text),
      orpheus: (text) => orpheus(text),
      play: (pcm, _rate, first) => Effect.sync(() => void played.push({ sample: pcm[0]!, first })),
      speak: (text) => Effect.sync(() => void spoken.push(text)),
    }).pipe(Effect.provide(TandemTelemetry.layerTest(events)));
    return { reply, played, spoken, events };
  });

it.effect("stays silent when nobody should read the reply", () =>
  Effect.gen(function* () {
    const { reply, played, spoken } = yield* setup(null, () => Stream.empty);
    expect(yield* reply.say("Hi.", false)).toEqual({ spoken: false });
    expect([played, spoken]).toEqual([[], []]);
  }),
);

it.effect("hands Apple the whole reply", () =>
  Effect.gen(function* () {
    const { reply, spoken, events } = yield* setup({ engine: "apple" }, () => Stream.empty);
    expect(yield* reply.say("Which calendar?", true)).toEqual({ spoken: true });
    expect(spoken).toEqual(["Which calendar?"]);
    expect(events).toEqual([
      { event: "tandem.reply", properties: { engine: "apple", outcome: "spoken" } },
    ]);
  }),
);

it.effect("plays Kokoro piece by piece, the first one cutting off what was playing", () =>
  Effect.gen(function* () {
    const { reply, played } = yield* setup({ engine: "kokoro", voice: "af_heart", speed: 1 }, () =>
      Stream.make(piece(1), piece(2), piece(3)),
    );
    const result = yield* reply.say("One. Two. Three.", false);
    expect(result.spoken).toBe(true);
    expect(typeof result.firstSoundMs).toBe("number");
    yield* reply.idle;
    expect(played).toEqual([
      { sample: 1, first: true },
      { sample: 2, first: false },
      { sample: 3, first: false },
    ]);
  }),
);

it.effect("a new reply stops the rest of the one before", () =>
  Effect.gen(function* () {
    const gate = yield* Queue.unbounded<TandemVoice.KokoroAudio>();
    const { reply, played } = yield* setup(
      { engine: "kokoro", voice: "af_heart", speed: 1 },
      (text) =>
        text === "old"
          ? Stream.make(piece(1)).pipe(Stream.concat(Stream.fromQueue(gate)))
          : Stream.make(piece(9)),
    );
    yield* reply.say("old", false);
    yield* reply.say("new", false);
    yield* Queue.offer(gate, piece(2));
    yield* reply.idle;
    expect(played).toEqual([
      { sample: 1, first: true },
      { sample: 9, first: true },
    ]);
  }),
);

it.effect("reports nothing spoken when Kokoro fails before its first sound", () =>
  Effect.gen(function* () {
    const { reply, played, events } = yield* setup(
      { engine: "kokoro", voice: "af_heart", speed: 1 },
      () => Stream.fail(new SpeechSynthesisError({ provider: "local", reason: "unavailable" })),
    );
    expect(yield* reply.say("Hi.", false)).toEqual({ spoken: false });
    expect(played).toEqual([]);
    expect(events).toEqual([
      { event: "tandem.reply", properties: { engine: "kokoro", outcome: "failed" } },
    ]);
  }),
);

it.effect("Stop at any moment of a reply's start still ends it", () =>
  Effect.gen(function* () {
    for (let steps = 0; steps < 30; steps++) {
      const { reply } = yield* setup({ engine: "kokoro", voice: "af_heart", speed: 1 }, () =>
        Stream.make(piece(1)),
      );
      const saying = yield* Effect.forkChild(reply.say("Hi.", false));
      for (let step = 0; step < steps; step++) yield* Effect.yieldNow;
      yield* reply.stop;
      yield* Effect.yieldNow.pipe(Effect.repeat({ times: 100 }));
      expect(saying.pollUnsafe(), `Stop after ${steps} steps`).toBeDefined();
    }
  }),
);

it.effect("streams Orpheus PCM chunks through the same speaker pipeline", () =>
  Effect.gen(function* () {
    const { reply, played, spoken, events } = yield* setup(
      {
        engine: "orpheus",
        voice: "leah",
        speed: 1,
        fallbacks: [{ engine: "apple" }],
      },
      () => Stream.empty,
      () => Stream.make(piece(10), piece(20)),
    );
    const result = yield* reply.say("Hello from Orpheus.", false);
    expect(result.spoken).toBe(true);
    expect(typeof result.firstSoundMs).toBe("number");
    yield* reply.idle;
    expect(played).toEqual([
      { sample: 10, first: true },
      { sample: 20, first: false },
    ]);
    expect(spoken).toEqual([]);
    expect(events).toEqual([
      {
        event: "tandem.reply",
        properties: { engine: "orpheus", outcome: "spoken", firstSoundMs: result.firstSoundMs },
      },
    ]);
  }),
);

it.effect("falls back to Kokoro when Orpheus fails before its first sound", () =>
  Effect.gen(function* () {
    const { reply, played, spoken, events } = yield* setup(
      {
        engine: "orpheus",
        voice: "leah",
        speed: 1,
        fallbacks: [{ engine: "kokoro", voice: "af_heart", speed: 1 }, { engine: "apple" }],
      },
      () => Stream.make(piece(42), piece(43)),
      () => Stream.fail(new DesktopControlUnavailableError({ reason: "503" })),
    );
    const result = yield* reply.say("Cluster offline.", false);
    expect(result.spoken).toBe(true);
    yield* reply.idle;
    expect(played).toEqual([
      { sample: 42, first: true },
      { sample: 43, first: false },
    ]);
    expect(spoken).toEqual([]);
    expect(events).toEqual([
      { event: "tandem.reply", properties: { engine: "orpheus", outcome: "failed" } },
      {
        event: "tandem.reply",
        properties: { engine: "kokoro", outcome: "spoken", firstSoundMs: result.firstSoundMs },
      },
    ]);
  }),
);

it.effect("falls back to Apple on macOS when Orpheus fails and Kokoro is not installed", () =>
  Effect.gen(function* () {
    const { reply, played, spoken, events } = yield* setup(
      {
        engine: "orpheus",
        voice: "leah",
        speed: 1,
        fallbacks: [{ engine: "apple" }],
      },
      () => Stream.empty,
      () => Stream.fail(new DesktopControlUnavailableError({ reason: "503" })),
    );
    const result = yield* reply.say("Falling back to Apple.", false);
    expect(result).toEqual({ spoken: true });
    expect(played).toEqual([]);
    expect(spoken).toEqual(["Falling back to Apple."]);
    expect(events).toEqual([
      { event: "tandem.reply", properties: { engine: "orpheus", outcome: "failed" } },
      { event: "tandem.reply", properties: { engine: "apple", outcome: "spoken" } },
    ]);
  }),
);

it.effect("does not fall back when Orpheus is stopped before its first sound", () =>
  Effect.gen(function* () {
    const gate = yield* Queue.unbounded<TandemVoice.KokoroAudio>();
    const { reply, played, spoken, events } = yield* setup(
      {
        engine: "orpheus",
        voice: "leah",
        speed: 1,
        fallbacks: [{ engine: "apple" }],
      },
      () => Stream.empty,
      () => Stream.fromQueue(gate),
    );
    const saying = yield* Effect.forkChild(reply.say("Interrupted.", false));
    yield* Effect.yieldNow;
    yield* reply.stop;
    const result = yield* Fiber.await(saying);
    expect(result._tag).toBe("Success");
    if (result._tag === "Success") expect(result.value).toEqual({ spoken: false });
    expect([played, spoken, events]).toEqual([[], [], []]);
  }),
);

it.effect(
  "requires opt-in, never falls back and keeps only its timings here in the linked path",
  () =>
    Effect.gen(function* () {
      const events: Parameters<typeof TandemTelemetry.layerTest>[0] = [];
      const played: number[] = [];
      const turns: string[] = [];
      let streams = 0;
      const reply = yield* makeReplyVoice({
        signal: (turn, intent) => Effect.sync(() => void turns.push(`${turn} ${intent}`)),
        studio: {
          linked: () => true,
          speak: () => (++streams === 1 ? Stream.make(piece(4)) : Stream.empty),
        },
        enabled: Effect.succeed(false),
        speaker: () => Effect.die("unexpected local fallback"),
        kokoro: () => Stream.die("unexpected local fallback"),
        orpheus: () => Stream.die("unexpected local fallback"),
        play: (pcm, _rate, _first, turn) =>
          Effect.sync(() => {
            turns.push(`${turn} play`);
            played.push(pcm[0]!);
          }),
        speak: () => Effect.die("unexpected local fallback"),
      }).pipe(Effect.provide(TandemTelemetry.layerTest(events)));
      expect((yield* reply.say("Private.", false, undefined, 1)).spoken).toBe(false);
      expect(streams).toBe(0);
      expect((yield* reply.say("Private.", true, undefined, 2)).spoken).toBe(true);
      yield* reply.idle;
      expect((yield* reply.say("Offline.", true, undefined, 3)).spoken).toBe(false);
      expect(turns).toEqual(["2 prepare", "2 play", "3 prepare", "3 discard"]);
      expect(played).toEqual([4]);
      expect(events).toEqual([
        {
          event: "tandem.reply",
          properties: { engine: "studio", outcome: "spoken", firstSoundMs: 0 },
        },
      ]);
      expect(events.every((one) => staysLocal("tandem.reply", one.properties))).toBe(true);
    }),
);
