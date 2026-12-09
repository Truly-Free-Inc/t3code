import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { McpServerName } from "./agentTools.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BotKind = Schema.Literals(["personal", "team"]);
export type BotKind = typeof BotKind.Type;

/** Where a wake came from, and where replies and approvals go. `t3` is T3 Code's own UI. */
export const BotChannelId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type BotChannelId = typeof BotChannelId.Type;
export const BOT_T3_CHANNEL: BotChannelId = "t3";

const ToolGlob = TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
  description:
    "A tool name, with * matching any run of characters. Built-in tools by bare name (Read, Bash); MCP tools as mcp__<server>__<tool>.",
});

/**
 * What a bot's turns may use. A tool runs only when an `allow` glob matches it and no `deny` glob
 * does, so a new tool is denied until a glob allows it. MCP servers outside `mcpServers` are not
 * attached at all.
 */
export const BotToolPolicy = Schema.Struct({
  mcpServers: Schema.Array(TrimmedNonEmptyString),
  allow: Schema.Array(ToolGlob),
  deny: Schema.Array(ToolGlob),
});
export type BotToolPolicy = typeof BotToolPolicy.Type;

/** What wakes the bot. Routines are scheduled tasks the bot owns. */
export const BotWake = Schema.Struct({
  mentions: Schema.Boolean,
  directMessages: Schema.Boolean,
  routines: Schema.Boolean,
});
export type BotWake = typeof BotWake.Type;

/** The person a turn acts for, as the channel adapter verified them. */
export const BotAsker = Schema.Struct({
  channel: BotChannelId,
  id: TrimmedNonEmptyString,
  email: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: TrimmedNonEmptyString,
});
export type BotAsker = typeof BotAsker.Type;

const GatewayUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2_000),
  Schema.isPattern(/^https?:\/\/\S+$/),
);

/** An extra form field sent with every token exchange, such as `audience` or `resource`. */
export const BotGatewayParam = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  value: Schema.String.check(Schema.isMaxLength(2_000)),
});
export type BotGatewayParam = typeof BotGatewayParam.Type;

/**
 * An MCP server the bot reaches as itself, on behalf of whoever asked. Each turn exchanges the
 * bot's client credentials for a short-lived token whose subject is the asker (RFC 8693), and
 * the turn gets this server with that token alone; nobody's own credentials are ever used.
 * The gateway's tools still need an `allow` glob, as `mcp__<name>__<tool>`.
 */
export const BotGatewaySettings = Schema.Struct({
  name: McpServerName,
  mcpUrl: GatewayUrl,
  tokenUrl: GatewayUrl,
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  /** How the asker is named in `subject_token`; the token is their email. */
  subjectTokenType: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  extraParams: Schema.Array(BotGatewayParam),
  /** Who T3 Code's own user is at the gateway; turns asked from T3 Code act for this email. */
  ownerEmail: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(320))),
});
export type BotGatewaySettings = typeof BotGatewaySettings.Type;

export const BotGateway = Schema.Struct({
  ...BotGatewaySettings.fields,
  /** Whether a client secret is stored. The secret itself never leaves the server. */
  clientSecretSet: Schema.Boolean,
});
export type BotGateway = typeof BotGateway.Type;

/** A gateway as the editor saves it: `clientSecret` is write-only and left out keeps the stored one. */
export const BotGatewayInput = Schema.Struct({
  ...BotGatewaySettings.fields,
  clientSecret: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_000))),
});
export type BotGatewayInput = typeof BotGatewayInput.Type;

const BOT_INSTRUCTIONS_MAX_LENGTH = 20_000;

export const Bot = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  kind: BotKind,
  owner: TrimmedNonEmptyString,
  instructions: Schema.String.check(Schema.isMaxLength(BOT_INSTRUCTIONS_MAX_LENGTH)),
  /** Bumped whenever the instructions or tool policy change. */
  rulesRev: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  projectId: ProjectId,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  toolPolicy: BotToolPolicy,
  gateway: Schema.optionalKey(BotGateway),
  wake: BotWake,
  enabled: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Bot = typeof Bot.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({ bots: ForwardCompatibleArray(Bot) });
export type BotListResult = typeof BotListResult.Type;

export const BotUpsertInput = Schema.Struct({
  id: Schema.optional(BotId),
  name: TrimmedNonEmptyString,
  kind: BotKind,
  instructions: Bot.fields.instructions,
  modelSelection: ModelSelection,
  /** Bot turns always ask before writes; a higher mode is stored but clamped when a turn runs. */
  runtimeMode: RuntimeMode,
  projectId: ProjectId,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  toolPolicy: BotToolPolicy,
  /** Null removes the gateway and its stored secret; left out keeps the stored one. */
  gateway: Schema.optionalKey(Schema.NullOr(BotGatewayInput)),
  wake: BotWake,
  enabled: Schema.Boolean,
});
export type BotUpsertInput = typeof BotUpsertInput.Type;

export const BotSetEnabledInput = Schema.Struct({ id: BotId, enabled: Schema.Boolean });
export type BotSetEnabledInput = typeof BotSetEnabledInput.Type;

export const BotDeleteInput = Schema.Struct({ id: BotId });
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotMutationResult = Schema.Struct({ bot: Bot });
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteResult = Schema.Struct({ id: BotId });
export type BotDeleteResult = typeof BotDeleteResult.Type;

/** A wake from T3 Code's own UI. The asker is the signed-in user; other channels wake on the server. */
export const BotMessageInput = Schema.Struct({
  botId: BotId,
  text: TrimmedNonEmptyString,
  /** Continue this conversation; omitted starts a new one. */
  conversationKey: Schema.optional(TrimmedNonEmptyString),
});
export type BotMessageInput = typeof BotMessageInput.Type;

export const BotWakeResult = Schema.Struct({
  threadId: ThreadId,
  conversationKey: TrimmedNonEmptyString,
});
export type BotWakeResult = typeof BotWakeResult.Type;

export const BotErrorReason = Schema.Literals([
  "disabled-in-settings",
  "not-found",
  "bot-disabled",
  "provider-cannot-enforce-tool-policy",
  "invalid",
  "failed",
]);
export type BotErrorReason = typeof BotErrorReason.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  reason: BotErrorReason,
  message: Schema.String,
  botId: Schema.optional(BotId),
  cause: Schema.optional(Schema.Defect()),
}) {}
