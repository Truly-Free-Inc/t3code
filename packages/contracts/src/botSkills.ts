import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { BotId } from "./bots.ts";

/**
 * A bot's skills are Claude-style skill folders (`SKILL.md` plus files) that T3 writes for the
 * bot's turns from accepted versions. A version the owner did not write waits for the owner.
 */

/** Lowercase words joined by `-`: what Claude accepts as a skill's folder and `name`. */
export const BotSkillName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
);
export type BotSkillName = typeof BotSkillName.Type;

const MAX_SKILL_FILES = 20;
const MAX_SKILL_FILE_CHARS = 100_000;
const MAX_SKILL_BODY_CHARS = 50_000;

/** A path inside the skill's folder: relative, `/`-separated, no `..`, and never `SKILL.md`. */
export const BotSkillFilePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/),
  Schema.makeFilter((path: string) =>
    path.split("/").some((part) => part === "." || part === "..")
      ? "A skill file stays inside its skill's folder."
      : path === "SKILL.md"
        ? "SKILL.md is written from the skill's body."
        : true,
  ),
);
export type BotSkillFilePath = typeof BotSkillFilePath.Type;

export const BotSkillFile = Schema.Struct({
  path: BotSkillFilePath,
  content: Schema.String.check(Schema.isMaxLength(MAX_SKILL_FILE_CHARS)),
});
export type BotSkillFile = typeof BotSkillFile.Type;

const BotSkillContent = {
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  body: Schema.String.check(Schema.isMaxLength(MAX_SKILL_BODY_CHARS)),
  files: Schema.Array(BotSkillFile).check(Schema.isMaxLength(MAX_SKILL_FILES)),
};

export const BotSkillVersionStatus = Schema.Literals(["pending", "accepted", "discarded"]);
export type BotSkillVersionStatus = typeof BotSkillVersionStatus.Type;

/** Who wrote a version: the owner, or the bot itself from one of its turns. */
export const BotSkillAuthor = Schema.Literals(["owner", "bot"]);
export type BotSkillAuthor = typeof BotSkillAuthor.Type;

/** A version as lists show it; the body and files come from `botSkills.get`. */
export const BotSkillVersionSummary = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  status: BotSkillVersionStatus,
  proposedBy: BotSkillAuthor,
  description: Schema.String,
  fileCount: Schema.Int,
  createdAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type BotSkillVersionSummary = typeof BotSkillVersionSummary.Type;

export const BotSkillSummary = Schema.Struct({
  name: BotSkillName,
  /** The version the bot runs; null until one is accepted. */
  acceptedVersion: Schema.NullOr(Schema.Int),
  versions: Schema.Array(BotSkillVersionSummary),
});
export type BotSkillSummary = typeof BotSkillSummary.Type;

export const BotSkillVersion = Schema.Struct({
  name: BotSkillName,
  ...BotSkillVersionSummary.fields,
  ...BotSkillContent,
});
export type BotSkillVersion = typeof BotSkillVersion.Type;

// ── Built-in behaviours ──────────────────────────────────────────────

/** Proactive work runs at most every 15 minutes; the instruction is its prompt. */
export const BotProactiveBehaviour = Schema.Struct({
  enabled: Schema.Boolean,
  intervalMinutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(15),
    Schema.isLessThanOrEqualTo(7 * 24 * 60),
  ),
  /** `{{bot}}` and `{{date}}` are filled in for each run. */
  instruction: Schema.String.check(Schema.isMaxLength(5_000)),
});
export type BotProactiveBehaviour = typeof BotProactiveBehaviour.Type;

export const BotIntroBehaviour = Schema.Struct({ enabled: Schema.Boolean });
export type BotIntroBehaviour = typeof BotIntroBehaviour.Type;

export const BotCheckInBehaviour = Schema.Struct({
  enabled: Schema.Boolean,
  afterDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(365)),
});
export type BotCheckInBehaviour = typeof BotCheckInBehaviour.Type;

export const DEFAULT_BOT_BEHAVIOURS = {
  proactive: { enabled: false, intervalMinutes: 24 * 60, instruction: "" },
  intro: { enabled: false },
  checkIn: { enabled: false, afterDays: 7 },
} as const;

/** Three switches every bot has, all off until its owner turns one on. */
export const BotBehaviours = Schema.Struct({
  proactive: BotProactiveBehaviour.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_BEHAVIOURS.proactive)),
  ),
  intro: BotIntroBehaviour.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_BEHAVIOURS.intro)),
  ),
  checkIn: BotCheckInBehaviour.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_BEHAVIOURS.checkIn)),
  ),
});
export type BotBehaviours = typeof BotBehaviours.Type;

// ── RPCs ─────────────────────────────────────────────────────────────

export const BotSkillsListInput = Schema.Struct({ botId: BotId });
export type BotSkillsListInput = typeof BotSkillsListInput.Type;

export const BotSkillsListResult = Schema.Struct({
  skills: ForwardCompatibleArray(BotSkillSummary),
  behaviours: BotBehaviours,
});
export type BotSkillsListResult = typeof BotSkillsListResult.Type;

export const BotSkillGetInput = Schema.Struct({
  botId: BotId,
  name: BotSkillName,
  version: Schema.Int,
});
export type BotSkillGetInput = typeof BotSkillGetInput.Type;

export const BotSkillGetResult = Schema.Struct({ skill: BotSkillVersion });
export type BotSkillGetResult = typeof BotSkillGetResult.Type;

/** The owner's own version, accepted as it is saved. */
export const BotSkillSaveInput = Schema.Struct({
  botId: BotId,
  name: BotSkillName,
  ...BotSkillContent,
});
export type BotSkillSaveInput = typeof BotSkillSaveInput.Type;

export const BotSkillDecideInput = Schema.Struct({
  botId: BotId,
  name: BotSkillName,
  version: Schema.Int,
});
export type BotSkillDecideInput = typeof BotSkillDecideInput.Type;

/** Stops the bot loading the skill; its versions stay for the record. */
export const BotSkillRemoveInput = Schema.Struct({ botId: BotId, name: BotSkillName });
export type BotSkillRemoveInput = typeof BotSkillRemoveInput.Type;

export const BotBehavioursSetInput = Schema.Struct({ botId: BotId, behaviours: BotBehaviours });
export type BotBehavioursSetInput = typeof BotBehavioursSetInput.Type;

/** Runs the bot's proactive check now, in its proactive thread, whatever its schedule. */
export const BotRunProactiveInput = Schema.Struct({ botId: BotId });
export type BotRunProactiveInput = typeof BotRunProactiveInput.Type;

export const BotRunProactiveResult = Schema.Struct({ threadId: ThreadId });
export type BotRunProactiveResult = typeof BotRunProactiveResult.Type;

/** A bot's proposal from one of its turns; the bot is the calling thread's, never an argument. */
export const BotSkillProposeInput = Schema.Struct({
  name: BotSkillName,
  ...BotSkillContent,
});
export type BotSkillProposeInput = typeof BotSkillProposeInput.Type;
