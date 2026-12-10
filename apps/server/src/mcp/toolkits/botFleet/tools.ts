import {
  BotId,
  BotKind,
  BrowserProfileId,
  ModelSelection,
  OrchestratorMcpFailure,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotService from "../../../bots/BotService.ts";
import * as BotThreads from "../../../bots/BotThreads.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const BOT_LIST_TOOL = "t3_bot_list";
export const BOT_CREATE_TOOL = "t3_bot_create";
export const BOT_MESSAGE_TOOL = "t3_bot_message";

const BotFleetRuntimeMode = Schema.Literals(["auto", "approval-required", "full-access"]);

const BotListItem = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  kind: BotKind,
  enabled: Schema.Boolean,
  instructionsPreview: Schema.String,
  brainPath: Schema.optionalKey(TrimmedNonEmptyString),
  latestThreadId: Schema.optionalKey(ThreadId),
  modelSelection: ModelSelection,
});

const CreatedBotSummary = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  kind: BotKind,
  enabled: Schema.Boolean,
  brainPath: Schema.optionalKey(TrimmedNonEmptyString),
  browserProfileId: Schema.optionalKey(BrowserProfileId),
  latestThreadId: Schema.optionalKey(ThreadId),
});

const BotListTool = Tool.make(BOT_LIST_TOOL, {
  description:
    "List the owner's bots with their ids, kinds, models, brain paths, and latest thread ids. Pass `includeDisabled: true` to include turned-off bots.",
  parameters: Schema.Struct({
    includeDisabled: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    bots: Schema.Array(BotListItem),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
  ],
})
  .annotate(Tool.Title, "List bots")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBotsOff);

const BotCreateTool = Tool.make(BOT_CREATE_TOOL, {
  description:
    "Create a new bot with its own dedicated brain folder, browser profile, and onboarding kickoff. Omit `modelSelection` inside a bot thread to inherit your own model; pass it explicitly from a regular thread.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    instructions: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
    kind: Schema.optionalKey(BotKind),
    modelSelection: Schema.optionalKey(ModelSelection),
    runtimeMode: Schema.optionalKey(BotFleetRuntimeMode),
    wake: Schema.optionalKey(
      Schema.Struct({
        mentions: Schema.optionalKey(Schema.Boolean),
        directMessages: Schema.optionalKey(Schema.Boolean),
        routines: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    allowTools: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    denyTools: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    mcpServers: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    bot: CreatedBotSummary,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
    BotThreads.BotThreads,
  ],
})
  .annotate(Tool.Title, "Create bot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBotsOff);

const BotMessageTool = Tool.make(BOT_MESSAGE_TOOL, {
  description:
    "Send a message to another bot by `botId` (from `t3_bot_list`), waking it in a dedicated conversation thread. Bot-to-bot chains are capped at 3 hops and a bot cannot message itself.",
  parameters: Schema.Struct({
    botId: BotId,
    text: TrimmedNonEmptyString,
    conversationKey: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    botId: BotId,
    botName: TrimmedNonEmptyString,
    threadId: ThreadId,
    conversationKey: TrimmedNonEmptyString,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
    BotThreads.BotThreads,
  ],
})
  .annotate(Tool.Title, "Message bot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBotsOff);

export const BotFleetToolkit = Toolkit.make(BotListTool, BotCreateTool, BotMessageTool);
