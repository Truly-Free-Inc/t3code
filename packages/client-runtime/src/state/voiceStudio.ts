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
} from "@t3tools/contracts/voiceStudio";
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
type Form = {
  mode: "speak" | "design" | "clone";
  description: string;
  refinement: string;
  language: string;
  accent: string;
  transcript: string;
  name: string;
  engine?: DesignEngine;
  cloneEngine?: CloneEngine;
  takes: 2 | 3;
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
      if ("jobs" in result) update({ jobs: result.jobs });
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
      if (revision === version)
        update({
          choice: undefined,
          attachments: [],
          form: freshForm(),
          brief: undefined,
          edited: undefined,
          status: undefined,
          jobs: [],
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

  return {
    run,
    configure,
    choose,
    choice,
    engine,
    cloneEngine,
    async mode(mode: Form["mode"]) {
      configure({ mode });
      if (mode === "clone" && thread) await run({ op: "attachments", thread });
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
      if (state.form.mode !== "design")
        return run(speechCommand(thread, key, text, voice, choice()));
      const model = engine();
      if (!model) return;
      const seed = Number.parseInt(key.slice(0, 7), 16);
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
    ) {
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
    async upload(key: string, bytes: ArrayBuffer) {
      if (!thread || bytes.byteLength < 1 || bytes.byteLength > 25 * 1024 * 1024)
        throw new Error("Choose up to 25 MB of audio.");
      const current = epoch;
      await transfer({ op: "upload", thread, key, size: bytes.byteLength }, bytes);
      if (epoch === current) await run({ op: "list", thread });
    },
    async download(job: VoiceJob) {
      if (!thread || job.state !== "succeeded" || job.size <= 0 || job.size > 50 * 1024 * 1024)
        throw new Error("Result unavailable.");
      const current = epoch;
      const bytes = new Uint8Array(job.size);
      for (let offset = 0; offset < job.size;) {
        const chunk = await transfer({ op: "download", id: job.id, offset, thread });
        if (current !== epoch || !chunk.byteLength || chunk.byteLength > job.size - offset)
          throw new Error("Transfer interrupted.");
        bytes.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
      }
      return bytes.buffer;
    },
  };
}
