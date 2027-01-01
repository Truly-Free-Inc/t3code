import { mSource, msg } from "gt-i18n";
import type {
  VoiceBrief,
  VoiceCommand,
  VoiceJob,
  VoiceResult,
  VoicePreset,
} from "@t3tools/contracts/voiceStudio";
import { resolveAssetUrl } from "./assets.ts";

type Status = Extract<VoiceResult, { release: string }>;
export type VoiceState = {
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
  let state: VoiceState = { jobs: [], busy: false };
  const listeners = new Set<() => void>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  let version = 0;
  const update = (patch: Partial<VoiceState>) => {
    state = { ...state, ...patch };
    for (const notify of listeners) notify();
  };
  async function run(input: VoiceCommand) {
    const revision = ++version;
    clearTimeout(timeout);
    update({ busy: true, error: undefined });
    try {
      const result = await request(input);
      if (revision !== version) return;
      if ("jobs" in result) update({ jobs: result.jobs });
      if ("description" in result) update({ brief: result, edited: undefined });
      else if ("voice" in result) {
        update({ status: result });
        if (!thread && (input.op === "status" || input.op === "preferences")) {
          await run({ op: "readBrief", voice: result.voice });
        }
      } else if ("tandem" in result && state.status)
        update({ status: { ...state.status, tandem: result.tandem } });
      if (input.op === "status" && thread) await run({ op: "list", thread });
    } catch (error) {
      if (revision === version)
        update({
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
  return {
    run,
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
