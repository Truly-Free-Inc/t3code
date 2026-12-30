/**
 * Turns the desktop app's microphone into words on this PC, for when the cluster call isn't there to:
 * the Mac's own recognition, for Windows. It has the model dictation uses in a process of its own, so
 * neither waits for the other. Sound and words stay in memory, and are never logged.
 */
import { DEFAULT_SPEECH_MODEL_ID, speechPcm16ToFloat32 } from "@t3tools/shared/speech";
import type { DesktopControlUnavailableError } from "@t3tools/contracts/desktopControl";
import type { TandemSurfaceEvent, TandemSurfaceOp } from "@t3tools/contracts/tandemSurface";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { ServerSettingsService } from "../serverSettings.ts";
import { getSpeechModel } from "../speech/model.ts";
import { loadNativeSpeechModel } from "../speech/native.ts";
import { SILERO_VAD } from "../speech/silero.ts";
import * as SpeechModelStore from "../speech/SpeechModelStore.ts";

/** Loading takes a few seconds and the loaded model about 1.2 GB, so it is let go after this. */
const IDLE = Duration.minutes(5);
/** Words come about this long after they were said, twice over. */
const WINDOW_MS = 560;
/** Later words for two thirds of the work, on a PC that can't keep up with the above. */
const SLOW_PC_WINDOW_MS = 1_040;
/** Too slow is spending more of the time than this on what was said in it. */
const MOST_BUSY = 0.7;
const JUDGED_AFTER_MS = 3_000;

type LocalEvent = Extract<TandemSurfaceEvent, { readonly event: "local-audio" | "local-end" }>;

class LocalHearingError extends Schema.TaggedError<LocalHearingError>()("TandemLocalHearingError", {
  cause: Schema.Defect(),
}) {}

type Model = Pick<
  Awaited<ReturnType<typeof loadNativeSpeechModel>>,
  "backend" | "begin" | "feed" | "finish" | "reset"
>;

export interface Ears {
  /** The model is on this PC. Only the person downloads it. */
  readonly ready: Effect.Effect<boolean>;
  /** Loads it until the scope closes. */
  readonly open: Effect.Effect<
    { readonly model: Model; readonly vadPath: string | undefined },
    LocalHearingError,
    Scope.Scope
  >;
}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new LocalHearingError({ cause }) });

export const ears = Effect.gen(function* () {
  const store = yield* SpeechModelStore.SpeechModelStore;
  const settings = yield* ServerSettingsService;
  const parakeet = getSpeechModel(DEFAULT_SPEECH_MODEL_ID)!;
  return {
    ready: store.isReady(parakeet),
    open: Effect.gen(function* () {
      const path = yield* store.installedPath(parakeet);
      if (path === undefined) return yield* new LocalHearingError({ cause: "missing-model" });
      // Dictation gets this small one the same way. Without it silence is recognized too.
      const vadPath = yield* store.download(SILERO_VAD).pipe(
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => undefined),
      );
      const acceleration = yield* settings.getSettings.pipe(
        Effect.map(({ speechAcceleration }) => speechAcceleration),
        Effect.orElseSucceed(() => "auto" as const),
      );
      // Ends the model's process, also while it is loading or at work.
      const over = yield* Effect.abortSignal;
      const model = yield* attempt(() =>
        loadNativeSpeechModel(path, over, undefined, acceleration, vadPath),
      );
      return { model, vadPath };
    }),
  } satisfies Ears;
});

/** Consecutive audio of a stream as one piece, without the audio of streams nobody wants any more. */
const merged = (events: ReadonlyArray<LocalEvent>) => {
  const unwanted = new Set(
    events.flatMap((event) => (event.event === "local-end" && !event.finish ? [event.stream] : [])),
  );
  const all: LocalEvent[] = [];
  for (const event of events) {
    if (event.event === "local-audio" && unwanted.has(event.stream)) continue;
    const last = all.at(-1);
    if (
      event.event === "local-audio" &&
      last?.event === "local-audio" &&
      last.stream === event.stream
    ) {
      all[all.length - 1] = { ...last, pcm: Buffer.concat([last.pcm, event.pcm]) };
    } else all.push(event);
  }
  return all;
};

/** Hears for the app until the scope closes. Nothing is loaded before the first sound. */
export const hear = Effect.fn("TandemLocalHearing.hear")(function* (
  surface: {
    readonly request: (
      op: TandemSurfaceOp,
    ) => Effect.Effect<unknown, DesktopControlUnavailableError>;
    readonly events: Stream.Stream<TandemSurfaceEvent>;
  },
  ears: Ears,
) {
  const heard = yield* Queue.unbounded<LocalEvent>();
  let windowMs = WINDOW_MS;
  /** Streams up to here are done. */
  let doneTo = 0;
  let open: { readonly stream: number; text: string; audioMs: number; busyMs: number } | undefined;

  const tell = (op: TandemSurfaceOp) => surface.request(op).pipe(Effect.ignore);
  const tellReady = Effect.flatMap(ears.ready, (ready) => tell({ op: "local-hearing", ready }));
  const finished = Effect.fnUntraced(function* (stream: number, text: string) {
    open = undefined;
    doneTo = stream;
    yield* tell({ op: "local-words", stream, text, done: true });
  });

  yield* surface.events.pipe(
    Stream.runForEach((event) => {
      switch (event.event) {
        case "local-audio":
        case "local-end":
          return Queue.offer(heard, event);
        // The model can be downloaded or removed at any time, and here is when it matters.
        case "listening":
          return Effect.forkScoped(tellReady);
        case "call":
          return event.state === "ended" ? Effect.forkScoped(tellReady) : Effect.void;
        default:
          return Effect.void;
      }
    }),
    Effect.forkScoped({ startImmediately: true }),
  );

  const take = Effect.fnUntraced(function* (
    event: LocalEvent,
    { model, vadPath }: Effect.Success<Ears["open"]>,
  ) {
    const { stream } = event;
    if (stream <= doneTo) return;
    if (event.event === "local-audio") {
      if (open?.stream !== stream) {
        yield* attempt(() =>
          model.begin({ timestamps: "none" }, vadPath !== undefined, vadPath, windowMs),
        );
        open = { stream, text: "", audioMs: 0, busyMs: 0 };
      }
      const now = open;
      const startedAt = yield* Clock.currentTimeMillis;
      const { text } = yield* attempt(() =>
        model.feed(new Float32Array(speechPcm16ToFloat32(event.pcm).buffer)),
      );
      now.busyMs += (yield* Clock.currentTimeMillis) - startedAt;
      now.audioMs += event.pcm.length / 32;
      if (text === null) return;
      now.text = `${text.committed} ${text.tentative}`.trim();
      return yield* tell({ op: "local-words", stream, text: now.text, done: false });
    }
    if (!event.finish) {
      if (open?.stream === stream) yield* attempt(() => model.reset());
      open = undefined;
      doneTo = stream;
      return;
    }
    if (open?.stream !== stream) return yield* finished(stream, "");
    const { audioMs, busyMs } = open;
    yield* finished(stream, yield* attempt(() => model.finish()));
    if (windowMs === WINDOW_MS && audioMs > JUDGED_AFTER_MS && busyMs > audioMs * MOST_BUSY) {
      windowMs = SLOW_PC_WINDOW_MS;
      yield* Effect.logInfo("tandem.hearing.slow", { audioMs, busyMs });
    }
  });

  let waiting: LocalEvent[] = [];
  /** From one sound until none came for a while. */
  const listen = Effect.gen(function* () {
    if (waiting.length === 0) waiting = merged(yield* Queue.takeAll(heard));
    let works = false;
    yield* Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const loaded = yield* ears.open;
      yield* Effect.logInfo("tandem.hearing.loaded", {
        backend: loaded.model.backend,
        ms: (yield* Clock.currentTimeMillis) - startedAt,
      });
      while (true) {
        for (let event = waiting[0]; event !== undefined; event = waiting[0]) {
          yield* take(event, loaded);
          waiting.shift();
          works = true;
        }
        const more = yield* Queue.takeAll(heard).pipe(Effect.timeoutOption(IDLE));
        if (Option.isNone(more)) return;
        waiting = merged(more.value);
      }
    }).pipe(
      Effect.catch(({ cause }) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Tandem could not hear on this PC", { cause });
          // The rest of what was being said is lost, and the next sound starts the model again.
          const [event] = waiting;
          if (event !== undefined) yield* finished(event.stream, open?.text ?? "");
          if (works) return;
          waiting = [];
          yield* tell({ op: "local-hearing", ready: false });
        }),
      ),
    );
  }).pipe(Effect.scoped);

  yield* Effect.forkScoped(Effect.forever(listen));
});
