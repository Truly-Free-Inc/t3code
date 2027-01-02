import { mSource, msg } from "gt-i18n";
import type {
  DesignEngine,
  CloneEngine,
  UploadedReference,
  VoiceBrief,
  VoiceCommand,
  VoiceJob,
  VoiceResult,
  VoicePreset,
  VoiceMedia,
  VoiceLine,
  VoiceAsset,
} from "@t3tools/contracts/voiceStudio";
import { VoiceCue } from "@t3tools/contracts/voiceStudio";
import * as Schema from "effect/Schema";
import { resolveAssetUrl } from "./assets.ts";

type Status = Extract<VoiceResult, { release: string }>;
export const engineName = (id: string) =>
  ({
    qwenDesign: "Qwen VoiceDesign",
    vox: "VoxCPM2",
    kokoro: "Kokoro",
    turbo: "Chatterbox Turbo",
    qwenBase: "Qwen Base",
  })[id] ?? id;
export const designText = (description: string, refinement: string) =>
  [description, refinement].filter(Boolean).join("\n");
export const speechCommand = (
  thread: string,
  key: string,
  text: string,
  voice: VoicePreset,
  profile?: string | null,
): VoiceCommand =>
  profile
    ? { op: "clone", thread, key, text, profile }
    : { op: "generate", thread, key, text, voice };
export const voiceModes = [
  "speak",
  "design",
  "clone",
  "transcribe",
  "cleanup",
  "script",
  "dub",
  "history",
] as const;
export type VoiceMode = (typeof voiceModes)[number];
export const voiceModeNames = {
  speak: msg("Speak"),
  design: msg("Design"),
  clone: msg("Voices"),
  transcribe: msg("Transcribe"),
  cleanup: msg("Cleanup & stems"),
  script: msg("Script & books"),
  dub: msg("Dubbing"),
  history: msg("Takes"),
};
const jobModes: Record<VoiceJob["kind"], VoiceMode> = {
  generate: "speak",
  clone: "speak",
  design: "design",
  transcribe: "transcribe",
  cleanup: "cleanup",
  separateStems: "cleanup",
  renderScript: "script",
  dub: "dub",
  translation: "dub",
};
export const audioJob = (job: VoiceJob) => job.kind !== "transcribe" && job.kind !== "translation";
export const scriptStats = (text: string, speed = 1) => {
  const words = text.trim().split(/\s+/u).filter(Boolean).length;
  return { words, seconds: Math.ceil((words * 60) / (150 * speed)) };
};
export const voiceTime = (seconds: number) =>
  Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
const cuesFromBytes = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(VoiceCue)));
type EditorLine = VoiceLine & { id: number };
const newLine = (voice: string, id: number): EditorLine => ({
  id,
  text: "",
  chapter: "",
  speaker: "",
  voice,
});
type Form = {
  mode: VoiceMode;
  speed: number;
  style: "natural" | "soft" | "bright";
  lines: readonly EditorLine[];
  pauseMs: number;
  target: string;
  auto: boolean;
  sourceCues: readonly VoiceCue[];
  segments: readonly VoiceCue[];
  asr: "whisper" | "parakeet";
  seed: number | null;
  filter: string;
  process: "enhance" | "denoise" | "vocals" | "four";
  description: string;
  refinement: string;
  language: string;
  accent: string;
  transcript: string;
  name: string;
  engine?: DesignEngine;
  cloneEngine?: CloneEngine;
  takes: 2 | 3 | 4;
};
const freshForm = (): Form => ({
  mode: "speak",
  description: "",
  refinement: "",
  language: "English",
  accent: "General American",
  transcript: "",
  name: "",
  takes: 2,
  speed: 1,
  style: "natural",
  lines: [],
  pauseMs: 350,
  target: "Spanish",
  auto: false,
  sourceCues: [],
  segments: [],
  asr: "whisper",
  process: "enhance",
  seed: null,
  filter: "",
});

export type VoiceState = {
  form: Form;
  formRevision: number;
  attachments: readonly { id: string; name: string }[];
  choice?: string | null | undefined;
  status?: Status | undefined;
  brief?: VoiceBrief | undefined;
  edited?: VoiceBrief | undefined;
  jobs: readonly VoiceJob[];
  preview?: { voice: string; job: string } | undefined;
  busy: boolean;
  error?: string | undefined;
};
export type VoiceRequest = (input: VoiceCommand) => Promise<VoiceResult>;
export const presetName = (voice: VoicePreset) => (voice === "af_heart" ? "Heart" : "Michael");
export const isActiveVoiceJob = (job: VoiceJob) =>
  job.state === "running" || job.state === "queued";

// One instance per mounted, scoped panel. Disposing a panel ends reads, never the worker job.
export function voiceSession(
  request: VoiceRequest,
  base: () => string | null,
  thread?: string,
  transport: typeof fetch = fetch,
) {
  let state: VoiceState = {
    jobs: [],
    busy: false,
    form: freshForm(),
    formRevision: 0,
    attachments: [],
  };
  const listeners = new Set<() => void>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  let version = 0;
  let lineId = 0;
  const retries = new Map<string, Extract<VoiceCommand, { key: string }>>();
  let sourceRevision = 0;

  const update = (patch: Partial<VoiceState>) => {
    state = { ...state, ...patch };
    for (const notify of listeners) notify();
  };
  async function run(input: VoiceCommand): Promise<VoiceResult | undefined> {
    const revision = ++version;
    clearTimeout(timeout);
    update({ busy: true, error: undefined });
    try {
      const result = await request(input);
      if (revision !== version) return;
      if ("jobs" in result) {
        if ("key" in input && input.op !== "upload")
          for (const id of result.submitted ?? []) retries.set(id, input);
        for (const id of retries.keys())
          if (!result.jobs.some((j) => j.id === id)) retries.delete(id);
        const previous = new Map(state.jobs.map((job) => [job.id, job]));
        update({
          jobs: result.jobs.map((job) => {
            const old = previous.get(job.id);
            return old?.state === "succeeded" && job.state === "succeeded" ? old : job;
          }),
        });
      }
      if ("attachments" in result) update({ attachments: result.attachments });
      if ("description" in result) {
        if (thread) {
          const { description, accent, language } = result;
          update({
            formRevision: state.formRevision + 1,
            form: {
              ...state.form,
              mode: "design",
              description,
              accent: accent || (!language ? "General American" : ""),
              language: language || "English",
              refinement: "",
            },
          });
        } else if ("version" in result) update({ brief: result, edited: undefined });
      } else if ("voice" in result) {
        update({
          status: result,
          ...(input.op === "revoke" || input.op === "selectProfile" || input.op === "preferences"
            ? { choice: undefined }
            : {}),
        });
        if (!thread && (input.op === "status" || input.op === "preferences")) {
          await run({ op: "readBrief", voice: result.voice });
        }
      } else if ("tandem" in result && state.status)
        update({ status: { ...state.status, tandem: result.tandem } });
      if (input.op === "status" && thread) await run({ op: "list", thread });
      return result;
    } catch (error) {
      if (revision === version) retries.clear();
      if (revision === version)
        update({
          choice: undefined,
          attachments: [],
          form: freshForm(),
          brief: undefined,
          edited: undefined,
          status: undefined,
          jobs: [],
          preview: undefined,
          error: error instanceof Error ? error.message : mSource(msg("Voice Studio unavailable")),
        });
    } finally {
      if (revision === version) {
        update({ busy: false });
        if (thread && state.jobs.some(isActiveVoiceJob))
          // oxlint-disable-next-line effecttsgo/global-timers -- The native and web view subscriptions run outside an Effect runtime.
          timeout = setTimeout(() => void run({ op: "list", thread }), 2500);
      }
    }
  }
  async function transfer(input: VoiceCommand, body?: ArrayBuffer) {
    const current = epoch;
    const origin = base();
    const url = origin && resolveAssetUrl(origin, "/api/voice-studio/media");
    if (!url) throw new Error("Reconnect to the environment.");
    const ticket = await request(input);
    if (!("ticket" in ticket) || current !== epoch || origin !== base())
      throw new Error("The connection changed.");
    const response = await transport(url, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: {
        Authorization: "Bearer " + ticket.ticket,
        "Content-Type": "application/octet-stream",
      },
      ...(body ? { body } : {}),
    });
    if (!response.ok) throw new Error("Voice transfer failed.");
    return response.arrayBuffer();
  }
  const configure = (changes: Partial<Form>) => update({ form: { ...state.form, ...changes } });
  const guidance = () => ({
    description: designText(state.form.description, state.form.refinement),
    language: state.form.language,
    accent: state.form.accent,
  });
  const choose = (choice: string | null) =>
    update({ choice, form: { ...state.form, mode: "speak" } });
  const engine = () => state.form.engine ?? state.status?.designEngines?.[0];
  const cloneEngine = () => state.form.cloneEngine ?? state.status?.cloneEngines?.[0];
  const choice = () => (state.choice === undefined ? state.status?.selected : state.choice);

  const voiceOptions = () => [
    ...(state.status?.voices ?? []).map((id) => ({ id, name: presetName(id) })),
    ...(state.status?.profiles ?? []).map(({ id, name }) => ({ id, name })),
  ];
  const configureLines = (lines: readonly EditorLine[]) => configure({ lines });
  const readCues = async (job: VoiceJob) => {
    const data = await download(job, job.kind === "translation" ? undefined : "manifest");
    return cuesFromBytes(new TextDecoder().decode(data));
  };
  async function download(job: VoiceJob, asset?: VoiceAsset) {
    const size = asset ? job.assets?.find((a) => a.name === asset)?.size : job.size;
    if (!thread || job.state !== "succeeded" || !size || size < 1 || size > 50 * 1024 * 1024)
      throw new Error("Result unavailable.");
    const current = epoch;
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size;) {
      const chunk = await transfer({
        op: "download",
        id: job.id,
        offset,
        thread,
        ...(asset ? { asset } : {}),
      });
      if (current !== epoch || !chunk.byteLength || chunk.byteLength > size - offset)
        throw new Error("Transfer interrupted.");
      bytes.set(new Uint8Array(chunk), offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  }
  async function upload(key: string, bytes: ArrayBuffer, workflow?: VoiceMedia) {
    if (!thread || bytes.byteLength < 1 || bytes.byteLength > 25 * 1024 * 1024)
      throw new Error("Choose up to 25 MB of audio.");
    const current = epoch;
    const revision = sourceRevision;
    const command = {
      op: "upload",
      thread,
      key,
      size: bytes.byteLength,
      ...(workflow ? { workflow } : {}),
    } as const;
    const id = new TextDecoder().decode(await transfer(command, bytes));
    if (epoch !== current) return;
    if (id && revision === sourceRevision) retries.set(id, command);
    await run({ op: "list", thread });
  }
  return {
    run,
    thread,
    voiceOptions,
    download,
    readCues,
    visibleJobs() {
      const { mode, filter } = state.form;
      if (mode === "clone") return state.jobs.filter((job) => job.id === state.preview?.job);
      const jobs = state.jobs.filter((job) =>
        mode === "history"
          ? !filter || job.kind === filter || job.state === filter
          : jobModes[job.kind] === mode,
      );
      return mode === "history"
        ? jobs
        : mode === "design"
          ? jobs.slice(0, state.form.takes).sort((a, b) => (a.take ?? 0) - (b.take ?? 0))
          : jobs.slice(0, 2);
    },
    replaceSource() {
      sourceRevision++;
      for (const [id, command] of retries) if (command.op === "upload") retries.delete(id);
      configure({ segments: [], sourceCues: [] });
    },
    canRetry: (id: string) => retries.has(id),
    async retry(id: string, key: string, source?: () => Promise<ArrayBuffer>) {
      const command = retries.get(id);
      if (!command) return;
      if (command.op === "upload") {
        const revision = sourceRevision;
        const bytes = await source?.();
        if (bytes && revision === sourceRevision) await upload(key, bytes, command.workflow);
      } else await run({ ...command, key });
    },
    async refine(job: VoiceJob) {
      if (!thread) return;
      const recipe = await run({ op: "inspectTake", thread, id: job.id });
      if (!recipe || !("transcript" in recipe)) return;
      const engine = state.status?.designEngines?.find((e) => e === job.engine);
      configure({ seed: job.seed ?? null, ...(engine ? { engine } : {}) });
      return recipe.transcript;
    },
    addLine(voice: string) {
      configureLines([...state.form.lines, newLine(voice, ++lineId)]);
    },
    changeLine(index: number, patch: Partial<VoiceLine>) {
      configureLines(
        state.form.lines.map((item, i) => (i === index ? { ...item, ...patch } : item)),
      );
    },
    moveLine(index: number, by: -1 | 0 | 1) {
      const lines = [...state.form.lines];
      const [line] = lines.splice(index, 1);
      if (line && by) lines.splice(index + by, 0, line);
      configureLines(lines);
    },
    render(key: string, index?: number) {
      if (!thread) return;
      const { lines, pauseMs } = state.form;
      return run({
        op: "renderScript",
        key,
        thread,
        lines: (index === undefined ? lines : lines.slice(index, index + 1)).map(
          ({ voice, chapter, speaker, text }) => ({ voice, chapter, speaker, text }),
        ),
        pauseMs,
      });
    },
    sendToDub(sourceCues: readonly VoiceCue[]) {
      configure({ mode: "dub", sourceCues, segments: [] });
    },
    editCue(index: number, text: string) {
      configure({
        segments: state.form.segments.map((cue, i) => (i === index ? { ...cue, text } : cue)),
      });
    },
    workflow(voice: VoicePreset, preview = false, consent = false): VoiceMedia {
      const { mode, asr, process, target, auto } = state.form;
      const segments = preview ? state.form.sourceCues : state.form.segments;
      if (mode === "cleanup")
        return process === "four" || process === "vocals"
          ? { op: "separateStems", split: process }
          : { op: "cleanup", mode: process };
      if (mode === "dub")
        return {
          op: "dub",
          target,
          preview,
          voice: auto ? "auto" : (choice() ?? voice),
          ...(consent ? { consent: true } : {}),
          ...(segments.length
            ? { segments: segments.map(({ start, end, text }) => ({ start, end, text })) }
            : {}),
        };
      return { op: "transcribe", engine: asr };
    },
    async preview(key: string, id: string, text: string) {
      if (!thread) return;
      const result = await run(
        id === "af_heart" || id === "am_michael"
          ? { op: "generate", key, thread, text, voice: id }
          : { op: "clone", key, thread, text, profile: id },
      );
      if (result && "jobs" in result) {
        const job = result.submitted?.[0] ?? result.jobs[0]?.id;
        if (job) update({ preview: { voice: id, job } });
      }
    },
    configure,
    choose,
    choice,
    engine,
    cloneEngine,
    async mode(mode: Form["mode"]) {
      if (mode !== "clone" && state.preview) update({ preview: undefined });
      configure({ mode });
      if (mode === "clone" && thread && thread !== "voice-window")
        await run({ op: "attachments", thread });
      if (mode === "design" && !state.form.description && state.status)
        await run({ op: "readBrief", voice: state.status.voice });
    },
    async enableTandem(id: string) {
      if (!state.status) return;
      const result = await run({ op: "selectProfile", id, version: state.status.version });
      if (result && "selected" in result && result.selected === id && result.live && !result.tandem)
        await run({ op: "tandem", enabled: true });
    },
    async submit(key: string, text: string, voice: VoicePreset) {
      if (!thread) return;
      if (state.form.mode !== "design") {
        const command = speechCommand(thread, key, text, voice, choice());
        if (command.op === "clone" || command.op === "generate")
          return run({
            ...command,
            ...(state.form.speed !== 1 ? { speed: state.form.speed } : {}),
            ...(state.form.style !== "natural" ? { style: state.form.style } : {}),
          });
        return;
      }
      const model = engine();
      if (!model) return;
      const seed = state.form.seed ?? Number.parseInt(key.slice(0, 7), 16);
      const input = guidance();
      const result = await run({
        op: "design",
        thread,
        key,
        text,
        engine: model,
        takes: state.form.takes,
        seed,
        ...input,
      });
      if (result)
        update({
          formRevision: state.formRevision + 1,
          form: { ...state.form, description: input.description, refinement: "" },
        });
    },
    async lock(
      key: string,
      source: { take: string } | { attachment: string } | { bytes: ArrayBuffer },
    ): Promise<VoiceResult | undefined> {
      const model = cloneEngine();
      if (!thread || !model) return;
      const lock = { name: state.form.name, engine: model, consent: true as const };
      if ("take" in source) return run({ op: "lock", thread, ...lock, source });
      const reference: UploadedReference = {
        ...lock,
        ...guidance(),
        transcript: state.form.transcript,
      };
      if ("attachment" in source)
        return run({ op: "lockAttachment", thread, key, attachment: source.attachment, reference });
      const current = epoch;
      await transfer(
        { op: "upload", thread, key, size: source.bytes.byteLength, reference },
        source.bytes,
      );
      if (current === epoch) return run({ op: "status" });
    },
    editBrief(field: "description" | "language" | "accent", value: string) {
      const brief = state.edited ?? state.brief;
      if (brief) update({ edited: { ...brief, [field]: value } });
    },
    snapshot: () => state,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      void run({ op: "status" });
      return () => {
        listeners.delete(notify);
        epoch++;
        version++;
        clearTimeout(timeout);
      };
    },
    upload,
  };
}

// Worker results are mono 16-bit PCM WAVs. Bound sampling work even for long masters.
export function voicePeaks(bytes: ArrayBuffer) {
  if (bytes.byteLength < 46) return [];
  const header = new DataView(bytes);
  if (
    header.getUint32(0) !== 0x52494646 ||
    header.getUint32(36) !== 0x64617461 ||
    header.getUint16(22, true) !== 1 ||
    header.getUint16(34, true) !== 16
  )
    return [];
  const samples = new Int16Array(bytes, 44, Math.floor((bytes.byteLength - 44) / 2));
  const bars = 60;
  const step = Math.max(1, Math.floor(samples.length / (bars * 256)));
  return Array.from({ length: bars }, (_, i) => {
    let peak = 0;
    const end = Math.floor(((i + 1) * samples.length) / bars);
    for (let j = Math.floor((i * samples.length) / bars); j < end; j += step)
      peak = Math.max(peak, Math.abs(samples[j]!));
    return { fraction: i / bars, level: Math.sqrt(peak / 32768) };
  });
}

export type VoicePeaks = ReturnType<typeof voicePeaks>;
