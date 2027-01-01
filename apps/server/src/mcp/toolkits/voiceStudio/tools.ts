import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  VoiceDesignInput,
  VoiceBookInput,
  VoiceMedia,
  deliveryFields,
  VoiceCloneInput,
  VoiceLockInput,
  VoiceAttachmentInput,
  VoiceError,
  VoicePreset,
  VoiceScript,
  VoiceAgentResult,
  VoiceStatus,
} from "@t3tools/contracts/voiceStudio";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as McpSchema from "effect/ai/McpSchema";
import * as Toolkit from "effect/ai/Toolkit";
import { VoiceStudio, type AgentCommand } from "../../../voiceStudio.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { McpInvocationContext, voiceOwnerOnly } from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";
import { threadAttachments } from "../studio/attachmentImport.ts";

const isStatus = Schema.is(VoiceStatus);
const empty = Schema.Record(Schema.String, Schema.Never);
const catalog = Schema.Struct({
  release: Schema.String,
  speech: Schema.String,
  transcription: Schema.String,
  maxCharacters: Schema.Int,
  maxUploadBytes: Schema.Int,
  live: Schema.Boolean,
});
const presets = Schema.Struct({ presets: Schema.Array(VoicePreset), selected: VoicePreset });
const resultSchema = Schema.Union([VoiceAgentResult, catalog, presets]);
const make = <Name extends string, F extends Schema.Top>(
  name: Name,
  description: string,
  parameters: F,
  read = false,
) =>
  Tool.make(name, {
    description,
    parameters,
    success: resultSchema,
    failure: Schema.Union([VoiceError, OrchestratorMcpFailure]),
    dependencies: [McpInvocationContext, ThreadManagementService],
  })
    .annotate(Tool.Readonly, read)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, voiceOwnerOnly);

const key = Schema.String.check(Schema.isPattern(/^[\w-]{1,100}$/)).annotate({
  description: "Unique request key. Reuse only to recover this submission.",
});
export const toolkit = Toolkit.make(
  make("voice_render_script", "Stitch voiced lines into a timed master.", VoiceBookInput),
  make(
    "voice_process",
    "Clean, separate, transcribe or dub a thread attachment. Preview translations before dubbing.",
    Schema.Struct({ key, attachment: Schema.String, workflow: VoiceMedia }),
  ),
  make(
    "voice_design",
    "Audition 2–4 seeded readings of the complete voice description. Pass language and accent separately.",
    VoiceDesignInput,
  ),
  make(
    "voice_lock_reference",
    "Lock an audition from this thread as a private reusable reference only with explicit user permission and voice rights.",
    VoiceLockInput,
  ),
  make(
    "voice_lock_attachment",
    "With explicit speaker consent and reuse rights, lock an audio attachment in this thread with its exact transcript.",
    VoiceAttachmentInput,
  ),
  make(
    "voice_clone",
    "Read a script using an owned locked profile ID from voice_status.",
    VoiceCloneInput,
  ),
  make("voice_status", "Check Voice Studio on mini-2 and the shared default.", empty, true),
  make(
    "voice_catalog",
    "Show the active speech and transcription models, limits and live approval.",
    empty,
    true,
  ),
  make(
    "voice_list",
    "List available English presets and the selected voice.",
    Schema.Struct({ liveOnly: Schema.optional(Schema.Boolean) }),
    true,
  ),
  make(
    "voice_job",
    "Get one Voice Studio job in this thread by ID, without private content.",
    Schema.Struct({ id: Schema.String.check(Schema.isUUID()) }),
    true,
  ),
  make(
    "voice_generate",
    "Send approved text via TruSphere for private speech. Results stay in this thread's Voice Studio for seven days.",
    Schema.Struct({ key, voice: VoicePreset, text: VoiceScript, ...deliveryFields }),
  ),
  make(
    "voice_transcribe",
    "Transcribe an audio file from this thread via TruSphere. Use its attachment ID. The user reviews the result in Voice Studio.",
    Schema.Struct({ key, attachment: Schema.String }),
  ),
  make("voice_jobs", "List this thread's Voice Studio jobs, without private content.", empty, true),
  make(
    "voice_job_control",
    "Cancel this thread's queued or running voice job.",
    Schema.Struct({
      id: Schema.String.check(Schema.isUUID()),
    }),
  ),
);
const denied = () =>
  new VoiceError({ message: "Voice Studio requires an approved owner session." });
export const layer = Access.toLayer(
  toolkit,
  Effect.map(Effect.serviceOption(VoiceStudio), (studio) => {
    const invoke = Effect.fn("VoiceTools.invoke")(function* (
      build: (thread: string) => AgentCommand,
    ) {
      const scope = yield* McpInvocationContext;
      if (!voiceOwnerOnly() || !scope.thread || Option.isNone(studio)) return yield* denied();
      const { threadId } = scope.thread;
      const command = build(threadId);
      if (
        command.op === "processAttachment" ||
        command.op === "transcribe" ||
        command.op === "lockAttachment"
      ) {
        const files = yield* threadAttachments(threadId).pipe(Effect.mapError(denied));
        if (
          !files.some(
            (file) =>
              file.type === "file" &&
              file.id === command.attachment &&
              (file.mimeType.startsWith("audio/") || file.mimeType.startsWith("video/")),
          )
        )
          return yield* denied();
      }
      return yield* studio.value.agent(threadId, command);
    });
    return {
      voice_render_script: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "renderScript", thread, ...input })),
        ),
      ),
      voice_process: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "processAttachment", thread, ...input })),
        ),
      ),
      voice_design: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "design", thread, ...input })),
        ),
      ),
      voice_lock_reference: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "lock", thread, ...input })),
        ),
      ),
      voice_lock_attachment: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "lockAttachment", thread, ...input })),
        ),
      ),
      voice_clone: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "clone", thread, ...input })),
        ),
      ),
      voice_status: Access.audited(
        Access.actsAsOwner("Voice Studio", () => invoke(() => ({ op: "status" }))),
      ),
      voice_list: Access.audited(
        Access.actsAsOwner("Voice Studio", ({ liveOnly }) =>
          Effect.gen(function* () {
            const current = yield* invoke(() => ({ op: "status" }));
            if (!isStatus(current)) return yield* denied();
            return {
              presets: liveOnly && !current.live ? [] : current.voices,
              selected: current.voice,
            };
          }),
        ),
      ),
      voice_catalog: Access.audited(
        Access.actsAsOwner("Voice Studio", () =>
          Effect.gen(function* () {
            const current = yield* invoke(() => ({ op: "status" }));
            if (!isStatus(current)) return yield* denied();
            return {
              release: current.release,
              speech: "Kokoro",
              transcription: "Whisper",
              maxCharacters: 2000,
              maxUploadBytes: 25 * 1024 * 1024,
              live: current.live,
            };
          }),
        ),
      ),
      voice_job: Access.audited(
        Access.actsAsOwner("Voice Studio", ({ id }) =>
          Effect.gen(function* () {
            const current = yield* invoke((thread) => ({ op: "list", thread }));
            if (!("jobs" in current)) return yield* denied();
            return { jobs: current.jobs.filter((job) => job.id === id) };
          }),
        ),
      ),
      voice_jobs: Access.audited(
        Access.actsAsOwner("Voice Studio", () => invoke((thread) => ({ op: "list", thread }))),
      ),
      voice_generate: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "generate", thread, ...input })),
        ),
      ),
      voice_transcribe: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "transcribe", thread, ...input })),
        ),
      ),
      voice_job_control: Access.audited(
        Access.actsAsOwner("Voice Studio", (input) =>
          invoke((thread) => ({ op: "cancel", thread, ...input })),
        ),
      ),
    } satisfies Access.Handlers<typeof toolkit.tools>;
  }),
);
