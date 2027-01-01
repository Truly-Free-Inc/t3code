/**
 * Reads a Tandem reply aloud. Kokoro and Orpheus stream PCM to the speaker as chunks arrive, and a
 * new reply cuts off the old one. If Orpheus fails before its first sound, it falls back to Kokoro
 * (if installed) or Apple (on macOS); in the live session `TandemReplyTurns.ts` queues turns.
 */
import type { DesktopControlUnavailableError } from "@t3tools/contracts/desktopControl";
import type { TandemVoicePreviewInput } from "@t3tools/contracts/tandemVoice";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as TandemTelemetry from "../telemetry/TandemTelemetry.ts";
import type { VoiceStudio } from "../voiceStudio.ts";
import { tandemSpeechText } from "./TandemVoiceText.ts";
import type * as TandemVoice from "./TandemVoice.ts";

export interface SaidAloud {
  readonly spoken: boolean;
  /** From the request to the first audio handed to the speaker, for streaming engines. */
  readonly firstSoundMs?: number;
}

const SILENT: SaidAloud = { spoken: false };

export const makeReplyVoice = Effect.fn("TandemReplyVoice.make")(function* (sink: {
  readonly studio?: Pick<VoiceStudio["Service"], "linked" | "speak"> | undefined;
  readonly enabled?: Effect.Effect<boolean>;
  readonly signal?: (turn: number, intent: "prepare" | "discard") => Effect.Effect<void>;
  readonly speaker: TandemVoice.TandemVoice["Service"]["speaker"];
  readonly kokoro: TandemVoice.TandemVoice["Service"]["kokoro"];
  readonly orpheus: TandemVoice.TandemVoice["Service"]["orpheus"];
  /** Queues PCM on the speaker; `first` cuts off whatever is playing. */
  readonly play: (
    pcm: Int16Array,
    rate: number,
    first: boolean,
    turn?: number,
  ) => Effect.Effect<void, DesktopControlUnavailableError>;
  /** Apple's voice, which also cuts off whatever is playing. */
  readonly speak: (
    text: string,
    turn?: number,
  ) => Effect.Effect<void, DesktopControlUnavailableError>;
}) {
  const scope = yield* Effect.scope;
  const recordTandem = yield* TandemTelemetry.recorder;
  const playing = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);

  const stopPlaying = Ref.getAndSet(playing, undefined).pipe(
    Effect.flatMap((fiber) => (fiber === undefined ? Effect.void : Fiber.interrupt(fiber))),
  );

  const speakApple = (text: string, turn?: number) =>
    sink.speak(text, turn).pipe(
      Effect.as<SaidAloud>({ spoken: true }),
      Effect.orElseSucceed(() => SILENT),
      Effect.tap(({ spoken }) =>
        recordTandem("tandem.reply", { engine: "apple", outcome: spoken ? "spoken" : "failed" }),
      ),
    );

  const streamPcm = Effect.fn("TandemReplyVoice.streamPcm")(function* (
    engine: "kokoro" | "orpheus" | "studio",
    text: string,
    voice: string,
    audio: Stream.Stream<TandemVoice.KokoroAudio, unknown>,
    turn?: number,
  ): Effect.fn.Return<{ readonly said: SaidAloud; readonly interrupted: boolean }> {
    const began = yield* Clock.currentTimeMillis;
    const firstSound = yield* Deferred.make<number | undefined>();
    let failed = false;
    let interrupted = false;
    let first = true;
    const fiber = yield* audio.pipe(
      Stream.runForEach((chunk) =>
        sink.play(chunk.pcm, chunk.rate, first, turn).pipe(
          Effect.andThen(
            first
              ? Clock.currentTimeMillis.pipe(
                  Effect.flatMap((now) => Deferred.succeed(firstSound, now - began)),
                )
              : Effect.void,
          ),
          Effect.tap(() => Effect.sync(() => (first = false))),
        ),
      ),
      Effect.tapError(() => Effect.sync(() => (failed = true))),
      Effect.tapError((error) =>
        engine === "studio"
          ? Effect.void
          : Effect.logWarning(
              `Tandem could not read a reply with ${engine === "orpheus" ? "Orpheus" : "Kokoro"}.`,
              { error: String(error) },
            ),
      ),
      Effect.onInterrupt(() => Effect.sync(() => (interrupted = true))),
      Effect.ignore,
      Effect.ensuring(Deferred.succeed(firstSound, undefined)),
      // Stopped before its first step, it would never tell of a first sound.
      Effect.forkIn(scope, { startImmediately: true }),
    );
    yield* Ref.set(playing, fiber);
    const firstSoundMs = yield* Deferred.await(firstSound);
    if (engine === "studio")
      return {
        said: firstSoundMs === undefined ? SILENT : { spoken: true, firstSoundMs },
        interrupted,
      };
    // Timings only, never what was said.
    yield* Effect.logInfo(engine === "orpheus" ? "tandem.voice.orpheus" : "tandem.voice.kokoro", {
      characters: text.length,
      voice,
      firstSoundMs,
    });
    // A reply cut off before its first sound, by the next one, neither played nor failed.
    if (failed || firstSoundMs !== undefined || (engine === "orpheus" && !interrupted)) {
      yield* recordTandem("tandem.reply", {
        engine,
        outcome: firstSoundMs === undefined ? "failed" : "spoken",
        firstSoundMs,
      });
    }
    return {
      said: firstSoundMs === undefined ? SILENT : { spoken: true, firstSoundMs },
      interrupted,
    };
  });

  const say = Effect.fn("TandemReplyVoice.say")(function* (
    text: string,
    aloud: boolean,
    choice?: TandemVoicePreviewInput,
    /** Names it where it plays, which then says when it is over. */
    turn?: number,
  ): Effect.fn.Return<SaidAloud> {
    let speech: Effect.Effect<SaidAloud>;
    if (choice === undefined && sink.studio?.linked()) {
      if (!aloud && !(yield* sink.enabled ?? Effect.succeed(false))) return SILENT;
      const spoken = tandemSpeechText(text);
      if (!spoken) return SILENT;
      speech = streamPcm("studio", text, "", sink.studio.speak(spoken), turn).pipe(
        Effect.map(({ said }) => said),
      );
    } else {
      const speaker = yield* sink.speaker(aloud, choice);
      if (speaker === null) return SILENT;
      speech = synthesize(speaker, text, turn);
    }
    yield* stopPlaying;
    if (turn !== undefined) yield* sink.signal?.(turn, "prepare") ?? Effect.void;
    const said = yield* speech;
    if (turn !== undefined && !said.spoken) yield* sink.signal?.(turn, "discard") ?? Effect.void;
    return said;
  });

  const synthesize = Effect.fnUntraced(function* (
    speaker: TandemVoice.ReplySpeaker,
    text: string,
    turn?: number,
  ): Effect.fn.Return<SaidAloud> {
    if (speaker.engine === "apple") {
      return yield* speakApple(text, turn);
    }
    if (speaker.engine === "kokoro") {
      const { said } = yield* streamPcm(
        "kokoro",
        text,
        speaker.voice,
        sink.kokoro(text, speaker.voice, speaker.speed),
        turn,
      );
      return said;
    }
    const primary = yield* streamPcm(
      "orpheus",
      text,
      speaker.voice,
      sink.orpheus(text, speaker.voice, speaker.speed),
      turn,
    );
    if (primary.said.spoken || primary.interrupted) return primary.said;
    for (const fallback of speaker.fallbacks ?? []) {
      if (fallback.engine === "apple") {
        const said = yield* speakApple(text, turn);
        if (said.spoken) return said;
        continue;
      }
      const result = yield* streamPcm(
        "kokoro",
        text,
        fallback.voice,
        sink.kokoro(text, fallback.voice, fallback.speed),
        turn,
      );
      if (result.said.spoken || result.interrupted) return result.said;
    }
    return SILENT;
  });

  /** Resolves once the reply playing now has handed all its audio to the speaker. */
  const idle = Ref.get(playing).pipe(
    Effect.flatMap((fiber) => (fiber === undefined ? Effect.void : Fiber.await(fiber))),
    Effect.asVoid,
  );

  return { say, idle, stop: stopPlaying };
});
