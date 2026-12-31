/**
 * Who reads Tandem's replies aloud, and the `tandem_voice` tool's settings. Kokoro runs through
 * the Read Aloud engine (`LocalSpeechSynthesis`), so its weights, checksums and runtime are the
 * ones Read Aloud already downloads; this file adds no second copy. Orpheus streams 24 kHz s16le
 * PCM from TruSphere's cluster endpoint using the server's existing NIP-98 + `X-Kev-Binding` auth.
 */
import { DesktopControlUnavailableError } from "@t3tools/contracts/desktopControl";
import {
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
  type SpeechSynthesisModelInstall,
  SpeechSynthesisError,
} from "@t3tools/contracts/readAloud";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  TANDEM_KOKORO_DEFAULT_VOICE,
  TANDEM_KOKORO_MODEL_ID,
  TANDEM_KOKORO_VOICES,
  TANDEM_ORPHEUS_DEFAULT_VOICE,
  TANDEM_ORPHEUS_VOICES,
  TANDEM_VOICE_SPEED_MAX,
  TANDEM_VOICE_SPEED_MIN,
  TandemOrpheusVoiceId,
  type TandemReplyEngine,
  type TandemSpeechModelInstall,
  type TandemVoiceInput,
  type TandemVoicePreviewInput,
  type TandemVoiceState,
} from "@t3tools/contracts/tandemVoice";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as KevBinding from "../bots/KevBinding.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as LocalSpeechSynthesis from "../speech/LocalSpeechSynthesis.ts";
import { tandemSpeechText } from "./TandemVoiceText.ts";

const ORPHEUS_SPEAK_PATH = "/api/v1/trucode/tandem-tts/speak";
const ORPHEUS_DEFAULT_SAMPLE_RATE = 24_000;
const ORPHEUS_REQUEST_TIMEOUT = "15 seconds";

const decodeCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }));
const encodeOrpheusSpeakBody = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.String,
      voice: TandemOrpheusVoiceId,
      speed: Schema.Number,
    }),
  ),
);

export type LocalReplySpeaker =
  | { readonly engine: "apple" }
  | { readonly engine: "kokoro"; readonly voice: string; readonly speed: number };

export type ReplySpeaker =
  | LocalReplySpeaker
  | {
      readonly engine: "orpheus";
      readonly voice: string;
      readonly speed: number;
      readonly fallbacks?: ReadonlyArray<LocalReplySpeaker>;
    };

export interface KokoroAudio {
  readonly pcm: Int16Array;
  readonly rate: number;
}

export class TandemVoice extends Context.Service<
  TandemVoice,
  {
    readonly state: Effect.Effect<TandemVoiceState>;
    /** Whether every reply is read aloud, without looking for the voice as `state` does. */
    readonly enabled: Effect.Effect<boolean>;
    readonly handle: (
      input: TandemVoiceInput,
    ) => Effect.Effect<TandemVoiceState, DesktopControlUnavailableError>;
    /**
     * Who reads a reply aloud now, or null to only show it. `aloud` is the reply's own request;
     * `choice` overrides the saved voice for a preview. Starts Kokoro's download when it is chosen
     * but missing, and meanwhile answers with Apple on a Mac.
     */
    readonly speaker: (
      aloud: boolean,
      choice?: TandemVoicePreviewInput,
    ) => Effect.Effect<ReplySpeaker | null>;
    /** Kokoro's audio for `text`, one piece per sentence or clause as each is synthesized. */
    readonly kokoro: (
      text: string,
      voice: string,
      speed: number,
    ) => Stream.Stream<KokoroAudio, SpeechSynthesisError>;
    /** Orpheus's streaming 24 kHz s16le PCM from the TruSphere cluster. */
    readonly orpheus: (
      text: string,
      voice: string,
      speed: number,
    ) => Stream.Stream<KokoroAudio, DesktopControlUnavailableError>;
  }
>()("t3/desktopControl/TandemVoice") {}

const refuse = (reason: string) => new DesktopControlUnavailableError({ reason });

const knownKokoroVoice = (id: string) => TANDEM_KOKORO_VOICES.some((entry) => entry.id === id);
const knownOrpheusVoice = (id: string): id is TandemOrpheusVoiceId =>
  TANDEM_ORPHEUS_VOICES.some((entry) => entry.id === id);

const parseSampleRate = (headers: Readonly<Record<string, string | undefined>>): number => {
  const headerRate = Number(headers["x-audio-sample-rate"]);
  if (Number.isInteger(headerRate) && headerRate > 0) return headerRate;
  const contentType = headers["content-type"];
  if (contentType !== undefined) {
    const match = /\brate=(\d+)/i.exec(contentType);
    const parsed = match ? Number(match[1]) : NaN;
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return ORPHEUS_DEFAULT_SAMPLE_RATE;
};

/**
 * Decodes streaming signed 16-bit little-endian mono PCM byte chunks into aligned `Int16Array`
 * views, carrying a trailing odd byte across chunk boundaries.
 */
const makePcmS16LeDecoder = (rate: number) => {
  let carry: number | undefined;
  return (chunk: Uint8Array): KokoroAudio | null => {
    const total = (carry === undefined ? 0 : 1) + chunk.byteLength;
    if (total < 2) {
      if (chunk.byteLength === 1) carry = chunk[0];
      return null;
    }
    const evenBytes = total & ~1;
    const aligned = new Uint8Array(evenBytes);
    let dstOffset = 0;
    if (carry !== undefined) {
      aligned[0] = carry;
      dstOffset = 1;
      carry = undefined;
    }
    const copyLen = evenBytes - dstOffset;
    aligned.set(chunk.subarray(0, copyLen), dstOffset);
    if (copyLen < chunk.byteLength) {
      carry = chunk[copyLen];
    }
    return {
      pcm: new Int16Array(aligned.buffer, aligned.byteOffset, evenBytes / 2),
      rate,
    };
  };
};

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const synthesis = yield* LocalSpeechSynthesis.LocalSpeechSynthesis;
  const binding = yield* Effect.serviceOption(KevBinding.KevBinding);
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const appleVoice = platform === "darwin";

  const current = settings.getSettings.pipe(Effect.orDie);
  const resolveEngine = (engine: TandemReplyEngine): TandemReplyEngine =>
    appleVoice || engine !== "apple" ? engine : "kokoro";

  const install = Effect.gen(function* () {
    const found = yield* synthesis.install(TANDEM_KOKORO_MODEL_ID);
    if (found === undefined) {
      return {
        state: "unavailable",
        reason: "Local speech models do not run on this machine.",
      } satisfies TandemSpeechModelInstall;
    }
    const { state, size, downloaded } = found;
    return {
      state: state === "verifying" ? "downloading" : state,
      ...(state === "installed" ? {} : { totalBytes: size }),
      ...(downloaded === undefined || state === "installed" ? {} : { downloadedBytes: downloaded }),
    } satisfies TandemSpeechModelInstall;
  });

  // Fetches the weights in the background, then loads them so the first reply starts quickly.
  const ensureKokoro = Effect.gen(function* () {
    const kokoro = yield* install;
    if (kokoro.state === "installed") {
      yield* synthesis.prepare(TANDEM_KOKORO_MODEL_ID).pipe(Effect.forkIn(scope));
      return true;
    }
    if (kokoro.state === "downloadable") {
      yield* synthesis.download(TANDEM_KOKORO_MODEL_ID).pipe(
        Effect.andThen(synthesis.prepare(TANDEM_KOKORO_MODEL_ID)),
        Effect.tapError((error) =>
          Effect.logWarning("Tandem could not download Kokoro.", { error: error._tag }),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
    }
    return false;
  });

  const describe = (saved: ServerSettings, withVoices = false) =>
    install.pipe(
      Effect.map((kokoro): TandemVoiceState => {
        const engine = resolveEngine(saved.tandemVoiceEngine);
        return {
          enabled: saved.tandemVoiceReplies,
          engine,
          voice:
            engine === "orpheus" ? saved.tandemVoiceOrpheusVoice : saved.tandemVoiceKokoroVoice,
          speed: saved.tandemVoiceSpeed,
          liveVoice: saved.desktopControlVoiceProvider === "gemini_live",
          kokoro,
          ...(withVoices
            ? { voices: TANDEM_KOKORO_VOICES, orpheusVoices: TANDEM_ORPHEUS_VOICES }
            : {}),
        };
      }),
    );

  const save = (patch: Parameters<typeof settings.updateSettings>[0]) =>
    settings
      .updateSettings(patch)
      .pipe(Effect.mapError((error) => refuse(`Could not save the voice: ${error.message}`)));

  const handle = Effect.fn("TandemVoice.handle")(function* (input: TandemVoiceInput) {
    switch (input.action) {
      case "get":
        return yield* describe(yield* current);
      case "list_voices":
        return yield* describe(yield* current, true);
      case "set_enabled": {
        if (input.enabled === undefined) return yield* refuse("set_enabled needs enabled.");
        return yield* describe(yield* save({ tandemVoiceReplies: input.enabled }));
      }
      case "set_voice": {
        const inferred =
          input.voice === undefined
            ? undefined
            : knownOrpheusVoice(input.voice)
              ? ("orpheus" as const)
              : knownKokoroVoice(input.voice)
                ? ("kokoro" as const)
                : undefined;
        const engine = input.engine ?? inferred;
        if (input.voice !== undefined) {
          if (engine === "orpheus" && !knownOrpheusVoice(input.voice)) {
            return yield* refuse(
              `No Orpheus voice ${input.voice}. Use one of: ${TANDEM_ORPHEUS_VOICES.map((entry) => entry.id).join(", ")}.`,
            );
          }
          if (engine !== "orpheus" && !knownKokoroVoice(input.voice)) {
            return yield* refuse(
              `No voice ${input.voice}. Use a Kokoro voice (${TANDEM_KOKORO_VOICES.map((entry) => entry.id).join(", ")}) or an Orpheus voice (${TANDEM_ORPHEUS_VOICES.map((entry) => entry.id).join(", ")}).`,
            );
          }
        }
        if (
          input.speed !== undefined &&
          !(input.speed >= TANDEM_VOICE_SPEED_MIN && input.speed <= TANDEM_VOICE_SPEED_MAX)
        ) {
          return yield* refuse(
            `Speed must be ${TANDEM_VOICE_SPEED_MIN} to ${TANDEM_VOICE_SPEED_MAX}.`,
          );
        }
        if (engine === "apple" && !appleVoice) {
          return yield* refuse(
            "Apple's voice exists only on a Mac. Use engine kokoro or orpheus here.",
          );
        }
        const saved = yield* save({
          ...(engine === undefined ? {} : { tandemVoiceEngine: engine }),
          ...(input.voice === undefined
            ? {}
            : engine === "orpheus"
              ? { tandemVoiceOrpheusVoice: input.voice }
              : { tandemVoiceKokoroVoice: input.voice }),
          ...(input.speed === undefined ? {} : { tandemVoiceSpeed: input.speed }),
        });
        if (saved.tandemVoiceEngine === "kokoro") yield* ensureKokoro;
        return yield* describe(saved);
      }
    }
  });

  const speaker = Effect.fn("TandemVoice.speaker")(function* (
    aloud: boolean,
    choice?: TandemVoicePreviewInput,
  ) {
    const saved = yield* current;
    if (!aloud && !saved.tandemVoiceReplies && choice === undefined) return null;
    const engine = resolveEngine(choice?.engine ?? saved.tandemVoiceEngine);
    const apple: LocalReplySpeaker | null = appleVoice ? { engine: "apple" } : null;
    if (engine === "apple") return apple;
    const speed = choice?.speed ?? saved.tandemVoiceSpeed;
    if (engine === "orpheus") {
      const voice = choice?.voice ?? saved.tandemVoiceOrpheusVoice;
      const fallbacks: Array<LocalReplySpeaker> = [];
      if (choice === undefined) {
        const kokoroState = yield* install;
        if (kokoroState.state === "installed") {
          fallbacks.push({
            engine: "kokoro",
            voice: knownKokoroVoice(saved.tandemVoiceKokoroVoice)
              ? saved.tandemVoiceKokoroVoice
              : TANDEM_KOKORO_DEFAULT_VOICE,
            speed,
          });
        }
        if (apple !== null) fallbacks.push(apple);
      }
      return {
        engine: "orpheus",
        voice: knownOrpheusVoice(voice) ? voice : TANDEM_ORPHEUS_DEFAULT_VOICE,
        speed,
        fallbacks,
      } satisfies ReplySpeaker;
    }
    if (!(yield* ensureKokoro)) return apple;
    const voice = choice?.voice ?? saved.tandemVoiceKokoroVoice;
    return {
      engine: "kokoro",
      voice: knownKokoroVoice(voice) ? voice : TANDEM_KOKORO_DEFAULT_VOICE,
      speed,
    } satisfies ReplySpeaker;
  });

  const kokoro = (text: string, voice: string, speed: number) => {
    const spoken = tandemSpeechText(text);
    return spoken === ""
      ? Stream.empty
      : synthesis
          .stream({ text: spoken, model: TANDEM_KOKORO_MODEL_ID, voice, speed, language: "en" })
          .pipe(
            Stream.filter(
              (part): part is Extract<typeof part, KokoroAudio> =>
                !(part instanceof Uint8Array) && "pcm" in part,
            ),
            Stream.map(({ pcm, rate }): KokoroAudio => ({ pcm, rate })),
          );
  };

  const orpheus = (
    text: string,
    voice: string,
    speed: number,
  ): Stream.Stream<KokoroAudio, DesktopControlUnavailableError> => {
    const spoken = tandemSpeechText(text).replace(/\n+/g, " ").trim();
    if (spoken === "") return Stream.empty;
    return Stream.unwrap(
      Effect.gen(function* () {
        const saved = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
        const base = saved ? KevBinding.truSphereBase(saved.teamRelayTruSphereUrl) : null;
        if (base === null || Option.isNone(binding) || Option.isNone(http)) {
          return yield* refuse("Orpheus cluster voice requires signing in to TruSphere.");
        }
        const url = `${base}${ORPHEUS_SPEAK_PATH}`;
        const body = new TextEncoder().encode(
          encodeOrpheusSpeakBody({
            text: spoken,
            voice: knownOrpheusVoice(voice) ? voice : TANDEM_ORPHEUS_DEFAULT_VOICE,
            speed,
          }),
        );
        const headers = yield* binding.value.authorizeRequest({
          url,
          method: "POST",
          body,
          bot: "tandem-tts",
        });
        if (Option.isNone(headers)) {
          return yield* refuse("Orpheus cluster voice requires signing in to TruSphere.");
        }

        const response = yield* http.value
          .execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeaders(headers.value),
              HttpClientRequest.bodyUint8Array(body, "application/json"),
            ),
          )
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
            Effect.timeout(ORPHEUS_REQUEST_TIMEOUT),
            Effect.mapError(() => refuse("Orpheus cluster voice is unreachable.")),
          );

        if (response.status === 401) {
          const json = yield* response.json.pipe(Effect.orElseSucceed(() => null));
          const code = Option.getOrUndefined(decodeCode(json))?.code;
          if (code !== undefined && KevBinding.DEAD_BINDING_CODES.has(code)) {
            yield* binding.value.forget(headers.value, code);
          }
          return yield* refuse("Orpheus cluster voice requires signing in to TruSphere.");
        }
        if (response.status < 200 || response.status >= 300) {
          return yield* refuse(`Orpheus cluster voice returned HTTP ${response.status}.`);
        }

        const decode = makePcmS16LeDecoder(parseSampleRate(response.headers));
        return response.stream.pipe(
          Stream.catchIf(
            (error) => error.reason._tag === "EmptyBodyError",
            () => Stream.empty,
          ),
          Stream.mapError(() => refuse("Orpheus audio stream ended unexpectedly.")),
          Stream.map(decode),
          Stream.filter((audio): audio is KokoroAudio => audio !== null),
        );
      }),
    );
  };

  // Every way of choosing Kokoro (any client's settings, the tool, a settings file) starts its download.
  // Subscribed now, so a change made right after construction is not missed.
  const changes = yield* settings.subscribeChanges;
  yield* changes.pipe(
    Stream.map(
      (saved) =>
        saved.tandemVoiceEngine === "kokoro" ||
        (!appleVoice && saved.tandemVoiceEngine === "apple" && saved.tandemVoiceReplies),
    ),
    Stream.changes,
    Stream.filter((wanted) => wanted),
    Stream.runForEach(() => ensureKokoro),
    Effect.forkScoped,
  );

  return TandemVoice.of({
    state: current.pipe(Effect.flatMap(describe)),
    enabled: Effect.map(current, (saved) => saved.tandemVoiceReplies),
    handle,
    speaker,
    kokoro,
    orpheus,
  });
});

export const layer = Layer.effect(TandemVoice, make);

/**
 * The real service over an in-memory Kokoro, for tests: `installed` or downloadable, `download`
 * seeing each install start, and the `audio` every synthesis yields.
 */
export const layerTest = (options: {
  readonly installed?: boolean;
  readonly download?: (modelId: string) => Effect.Effect<void>;
  readonly audio?: ReadonlyArray<KokoroAudio>;
  readonly platform?: NodeJS.Platform;
}) => {
  const catalog = EMPTY_SPEECH_SYNTHESIS_CATALOG;
  const missing = new SpeechSynthesisError({ provider: "local", reason: "missing-model" });
  return layer.pipe(
    Layer.provide(
      Layer.succeed(
        LocalSpeechSynthesis.LocalSpeechSynthesis,
        LocalSpeechSynthesis.LocalSpeechSynthesis.of({
          catalog: Effect.succeed(catalog),
          install: Effect.fn("TandemVoice.test.install")(function* () {
            return yield* Effect.succeed<SpeechSynthesisModelInstall>(
              options.installed
                ? { state: "installed", size: 207_934_720 }
                : { state: "downloadable", size: 226_845_969 },
            );
          }),
          download: Effect.fn("TandemVoice.test.download")(function* (modelId) {
            yield* options.download?.(modelId) ?? Effect.void;
            return catalog;
          }),
          cancel: Effect.fn("TandemVoice.test.cancel")(function* () {
            return yield* Effect.succeed(catalog);
          }),
          prepare: Effect.fn("TandemVoice.test.prepare")(function* () {
            yield* Effect.void;
          }),
          link: Effect.fn("TandemVoice.test.link")(function* () {
            return yield* Effect.succeed(catalog);
          }),
          remove: Effect.fn("TandemVoice.test.remove")(function* () {
            return yield* Effect.succeed(catalog);
          }),
          stream: () =>
            Stream.fromIterable(
              (options.audio ?? []).map((audio) => ({
                ...audio,
                startSeconds: 0,
                span: { start: 0, end: 0 },
              })),
            ),
          wordTiming: Effect.undefined,
          align: Effect.fn("TandemVoice.test.align")(function* () {
            return yield* missing;
          }),
        }),
      ),
    ),
    Layer.provide(Layer.succeed(HostProcess.Platform, options.platform ?? "darwin")),
  );
};
