import * as Schema from "effect/Schema";

export const VoicePreset = Schema.Literals(["af_heart", "am_michael"]);
export type VoicePreset = typeof VoicePreset.Type;
const thread = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const key = Schema.String.check(Schema.isPattern(/^[\w-]{1,100}$/));
const id = Schema.String.check(Schema.isUUID());
export const VoiceScript = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000));
export const VoiceBrief = Schema.Struct({
  voice: VoicePreset,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  description: Schema.String.check(Schema.isMaxLength(16384)),
  language: Schema.String.check(Schema.isMaxLength(256)),
  accent: Schema.String.check(Schema.isMaxLength(1024)),
});
export type VoiceBrief = typeof VoiceBrief.Type;
export const DesignEngine = Schema.Literals(["qwenDesign", "vox", "kokoro", "turbo"]);
export const CloneEngine = Schema.Literals(["turbo", "qwenBase"]);
export type DesignEngine = typeof DesignEngine.Type;
export type CloneEngine = typeof CloneEngine.Type;
const { description, language, accent } = VoiceBrief.fields;
const guidance = { description, language, accent };
const lock = {
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  engine: CloneEngine,
  consent: Schema.Literal(true),
};
export const ReferenceInfo = Schema.Struct({ ...guidance, transcript: VoiceScript });
export const UploadedReference = Schema.Struct({ ...lock, ...ReferenceInfo.fields });
export type UploadedReference = typeof UploadedReference.Type;
export const VoiceDesignInput = Schema.Struct({
  ...guidance,
  engine: DesignEngine,
  text: VoiceScript,
  key,
  seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2147483645 })),
  takes: Schema.Literals([2, 3]),
});
export const VoiceCloneInput = Schema.Struct({ text: VoiceScript, key, profile: id });
export const VoiceLockInput = Schema.Struct({ ...lock, source: Schema.Struct({ take: id }) });
export const VoiceAttachmentInput = Schema.Struct({
  attachment: Schema.String,
  key,
  reference: UploadedReference,
});
const VoiceProfile = Schema.Struct({
  id,
  name: Schema.String,
  engine: CloneEngine,
  live: Schema.Boolean,
});
export type VoiceProfile = typeof VoiceProfile.Type;

export const VoiceCommand = Schema.Union([
  Schema.Struct({ op: Schema.Literal("design"), thread, ...VoiceDesignInput.fields }),
  Schema.Struct({ op: Schema.Literal("clone"), thread, ...VoiceCloneInput.fields }),
  Schema.Struct({ op: Schema.Literal("lock"), thread, ...VoiceLockInput.fields }),
  Schema.Struct({ op: Schema.Literal("lockAttachment"), thread, ...VoiceAttachmentInput.fields }),
  Schema.Struct({ op: Schema.Literal("attachments"), thread }),
  Schema.Struct({ op: Schema.Literal("inspectProfile"), id }),
  Schema.Struct({ op: Schema.Literal("selectProfile"), id, version: Schema.Int }),
  Schema.Struct({ op: Schema.Literal("revoke"), id }),
  Schema.Struct({ op: Schema.Literal("status") }),
  Schema.Struct({ op: Schema.Literal("readBrief"), voice: VoicePreset }),
  Schema.Struct({ op: Schema.Literal("saveBrief"), ...VoiceBrief.fields }),
  Schema.Struct({ op: Schema.Literal("preferences"), voice: VoicePreset, version: Schema.Int }),
  Schema.Struct({ op: Schema.Literal("tandem"), enabled: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("list"), thread }),
  Schema.Struct({
    op: Schema.Literal("generate"),
    thread,
    key,
    voice: VoicePreset,
    text: VoiceScript,
  }),
  Schema.Struct({
    op: Schema.Literal("upload"),
    thread,
    key,
    reference: Schema.optional(UploadedReference),
    size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 * 1024 * 1024 })),
  }),
  Schema.Struct({
    op: Schema.Literal("download"),
    thread,
    id,
    offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 * 1024 * 1024 })),
  }),
  Schema.Struct({ op: Schema.Literals(["cancel", "delete"]), thread, id }),
]);
export type VoiceCommand = typeof VoiceCommand.Type;
export const VoiceJob = Schema.Struct({
  id,
  kind: Schema.Literals(["generate", "transcribe", "design", "clone"]),
  engine: Schema.optional(Schema.NullOr(Schema.String)),
  take: Schema.optional(Schema.NullOr(Schema.Int)),
  seed: Schema.optional(Schema.NullOr(Schema.Int)),
  state: Schema.Literals(["queued", "running", "succeeded", "interrupted", "failed", "cancelled"]),
  created: Schema.Int,
  expires: Schema.Int,
  voice: Schema.NullOr(VoicePreset),
  size: Schema.Int,
  release: Schema.String,
});
export type VoiceJob = typeof VoiceJob.Type;
export const VoiceStatus = Schema.Struct({
  voice: VoicePreset,
  version: Schema.Int,
  live: Schema.Boolean,
  release: Schema.String,
  designEngines: Schema.optional(Schema.Array(DesignEngine)),
  cloneEngines: Schema.optional(Schema.Array(CloneEngine)),
  profiles: Schema.optional(Schema.Array(VoiceProfile)),
  selected: Schema.optional(Schema.NullOr(id)),
  voices: Schema.Array(VoicePreset),
});
export const VoiceJobs = Schema.Struct({ jobs: Schema.Array(VoiceJob) });
export const VoiceAgentResult = Schema.Union([
  Schema.Struct({ ...VoiceStatus.fields, tandem: Schema.Boolean }),
  VoiceJobs,
]);
export type VoiceAgentResult = typeof VoiceAgentResult.Type;
export const VoiceResult = Schema.Union([
  VoiceAgentResult,
  ReferenceInfo,
  Schema.Struct({
    attachments: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
  VoiceBrief,
  Schema.Struct({ ticket: Schema.String }),
  Schema.Struct({ tandem: Schema.Boolean }),
]);
export type VoiceResult = typeof VoiceResult.Type;
export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", {
  message: Schema.String,
}) {}
