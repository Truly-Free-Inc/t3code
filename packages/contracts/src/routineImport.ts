import * as Schema from "effect/Schema";

import { ScheduledTaskId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { BotId } from "./bots.ts";
import { ScheduledTaskUpsertSchedule } from "./scheduledTask.ts";

/**
 * A bot's own export of its routines, written by the bot on another platform
 * (docs/user/routine-import.md has the prompt that asks for it). Keys are snake_case because a
 * bot writes this file by hand.
 */
export const ROUTINE_SELF_EXPORT_FORMAT = "t3.routine-export/v1";

export const RoutineSelfExportTriggerType = Schema.Literals([
  "schedule",
  "webhook",
  "slack_message",
  "slack_mention",
  "slack_reaction",
  "github",
  "gmail_received",
  "app_event",
  "other",
]);
export type RoutineSelfExportTriggerType = typeof RoutineSelfExportTriggerType.Type;

export const RoutineSelfExportTrigger = Schema.Struct({
  type: RoutineSelfExportTriggerType,
  /** Five-field cron for `schedule`, such as `30 9 * * 1-5`. */
  cron: Schema.optionalKey(Schema.String),
  /** IANA zone the cron is read in, such as America/Denver. */
  timezone: Schema.optionalKey(Schema.String),
  /** The event filter or narrowing text, verbatim. */
  filter: Schema.optionalKey(Schema.String),
  /** Channel, repository, events or mailbox the trigger listens to. */
  details: Schema.optionalKey(Schema.String),
});
export type RoutineSelfExportTrigger = typeof RoutineSelfExportTrigger.Type;

export const RoutineSelfExportSkill = Schema.Struct({
  name: TrimmedNonEmptyString,
  /** The full SKILL.md text; null when the bot cannot read it. */
  text: Schema.NullOr(Schema.String),
});
export type RoutineSelfExportSkill = typeof RoutineSelfExportSkill.Type;

export const RoutineSelfExportRoutine = Schema.Struct({
  automation_id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  /** The exact saved instruction; null when the bot cannot read it verbatim. */
  instruction: Schema.NullOr(Schema.String),
  trigger: RoutineSelfExportTrigger,
  who_can_use: Schema.optionalKey(Schema.Literals(["only_me", "everyone_with_access"])),
  skills_used: Schema.optionalKey(Schema.Array(RoutineSelfExportSkill)),
  connectors_used: Schema.optionalKey(Schema.Array(Schema.String)),
  files_used: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Who calls the webhook. Never the URL or key. */
  webhook_caller: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.Struct({ at: Schema.String, result: Schema.String })),
});
export type RoutineSelfExportRoutine = typeof RoutineSelfExportRoutine.Type;

export const RoutineSelfExport = Schema.Struct({
  format: Schema.Literal(ROUTINE_SELF_EXPORT_FORMAT),
  bot: Schema.Struct({
    /** The bot's id on the other platform, when it knows it. */
    id: Schema.optionalKey(TrimmedNonEmptyString),
    name: TrimmedNonEmptyString,
    /** The bot's rules and memory, for the owner to copy by hand. Not imported. */
    instructions: Schema.optionalKey(Schema.String),
  }),
  routines: Schema.Array(RoutineSelfExportRoutine),
});
export type RoutineSelfExport = typeof RoutineSelfExport.Type;

/** Which T3 bot takes over the routines of a bot from the export. */
export const RoutineImportBotMapping = Schema.Struct({
  sourceBotId: TrimmedNonEmptyString,
  botId: BotId,
});
export type RoutineImportBotMapping = typeof RoutineImportBotMapping.Type;

const MAX_IMPORT_TEXT = 4_000_000;

export const RoutineImportInput = Schema.Struct({
  /** The routine inventory CSV, as text. */
  inventoryCsv: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MAX_IMPORT_TEXT))),
  /** Each bot's self-export JSON, as text. */
  selfExports: Schema.Array(Schema.String.check(Schema.isMaxLength(MAX_IMPORT_TEXT))),
  mappings: Schema.Array(RoutineImportBotMapping),
});
export type RoutineImportInput = typeof RoutineImportInput.Type;

export const RoutineImportSkipReason = Schema.Literals([
  "deleted",
  "paused",
  "platform_default",
  "duplicate",
  "already_imported",
]);
export type RoutineImportSkipReason = typeof RoutineImportSkipReason.Type;

export const RoutineImportAttentionReason = Schema.Literals([
  "needs_self_export",
  "unknown_trigger",
  "needs_trigger",
  "unsupported_schedule",
  "invalid_time_zone",
  "unmapped_bot",
]);
export type RoutineImportAttentionReason = typeof RoutineImportAttentionReason.Type;

/** A built-in bot switch that replaces a platform's default routine. */
export const RoutineImportBehaviour = Schema.Literals([
  "proactive_work",
  "intro_on_first_contact",
  "inactivity_check_in",
]);
export type RoutineImportBehaviour = typeof RoutineImportBehaviour.Type;

export const RoutineImportNote = Schema.Literals([
  /** A webhook routine gets a new URL; its callers must be pointed at it. */
  "new_webhook_url",
  /** An every-N-hours cron becomes an interval that is not pinned to the hour. */
  "approximate_interval",
  /** The routine uses skills, which are imported separately. */
  "uses_skills",
]);
export type RoutineImportNote = typeof RoutineImportNote.Type;

export const RoutineImportPlanItem = Schema.Struct({
  sourceId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** The trigger as the source names it. */
  sourceTrigger: Schema.String,
  action: Schema.Literals(["create", "skip", "attention"]),
  reason: Schema.optionalKey(Schema.Union([RoutineImportSkipReason, RoutineImportAttentionReason])),
  /** For `needs_trigger`: the T3 trigger type it waits for. */
  needsTrigger: Schema.optionalKey(Schema.String),
  /** For `platform_default`: the built-in switch to turn on instead. */
  behaviour: Schema.optionalKey(RoutineImportBehaviour),
  /** The source cron or zone a schedule could not use. */
  detail: Schema.optionalKey(Schema.String),
  schedule: Schema.optionalKey(ScheduledTaskUpsertSchedule),
  timeZone: Schema.optionalKey(TrimmedNonEmptyString),
  notes: Schema.Array(RoutineImportNote),
});
export type RoutineImportPlanItem = typeof RoutineImportPlanItem.Type;

export const RoutineImportPlanBot = Schema.Struct({
  sourceBotId: TrimmedNonEmptyString,
  /** The bot's owner on the source platform. */
  owner: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(BotId),
  hasSelfExport: Schema.Boolean,
  /** Deleted and paused routines are only counted. */
  deleted: Schema.Int,
  paused: Schema.Int,
  items: Schema.Array(RoutineImportPlanItem),
});
export type RoutineImportPlanBot = typeof RoutineImportPlanBot.Type;

export const RoutineImportPlan = Schema.Struct({
  bots: Schema.Array(RoutineImportPlanBot),
  /** Inputs that could not be read, such as a self-export that is not valid JSON. */
  problems: Schema.Array(Schema.String),
});
export type RoutineImportPlan = typeof RoutineImportPlan.Type;

export const RoutineImportApplyResult = Schema.Struct({
  created: Schema.Array(
    Schema.Struct({ sourceId: TrimmedNonEmptyString, taskId: ScheduledTaskId, botId: BotId }),
  ),
  plan: RoutineImportPlan,
});
export type RoutineImportApplyResult = typeof RoutineImportApplyResult.Type;

export class RoutineImportError extends Schema.TaggedError<RoutineImportError>()(
  "RoutineImportError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
