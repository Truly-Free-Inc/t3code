import { type BotAsker, type BotError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "../../../bots/BotService.ts";
import * as BotThreads from "../../../bots/BotThreads.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { BOT_CREATE_TOOL, BOT_LIST_TOOL, BOT_MESSAGE_TOOL, BotFleetToolkit } from "./tools.ts";

export const BOT_CHANNEL = "bot";
export const MAX_BOT_HOPS = 3;

const INSTRUCTIONS_PREVIEW_MAX_CHARS = 200;

export const DEFAULT_BOT_ALLOW_TOOLS: ReadonlyArray<string> = [
  "Read",
  "Write",
  "Edit",
  "Glob",
  "Grep",
  "mcp__t3-code__preview_*",
  "mcp__t3-code__orchestrator_capabilities",
  "mcp__t3-code__delegate_task",
  "mcp__t3-code__task_status",
  "mcp__t3-code__task_cancel",
  "mcp__t3-code__t3_bot_list",
  "mcp__t3-code__t3_bot_create",
  "mcp__t3-code__t3_bot_message",
];

const BOT_ROUTINES_MCP_TOOL = "mcp__t3-code__bot_routines";

export const formatBotAskerId = (sender: string, hop: number): string => `${sender}#hop=${hop}`;

const parseBotAskerHop = (asker: Pick<BotAsker, "channel" | "id">): number => {
  if (asker.channel !== BOT_CHANNEL) return 0;
  const match = /#hop=(\d+)$/u.exec(asker.id);
  return match?.[1] === undefined ? 1 : Number.parseInt(match[1], 10);
};

const previewInstructions = (instructions: string): string => {
  const normalized = instructions.trim().replaceAll(/\s+/gu, " ");
  const chars = Array.from(normalized);
  return chars.length <= INSTRUCTIONS_PREVIEW_MAX_CHARS
    ? normalized
    : `${chars.slice(0, INSTRUCTIONS_PREVIEW_MAX_CHARS).join("")}…`;
};

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const toFailure = (error: BotError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "not-allowed" || error.reason === "disabled-in-settings"
        ? "capability_denied"
        : error.reason === "failed"
          ? "orchestration_error"
          : "invalid_request",
    message: error.message,
  });

const botThreadsFailure = (error: BotThreads.BotThreadsReadError) =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(BotFleetToolkit, {
  [BOT_LIST_TOOL]: McpToolAccess.reads((params) =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const listed = yield* bots.list().pipe(Effect.mapError(toFailure));
      const includeDisabled = params.includeDisabled === true;
      return {
        bots: listed.bots
          .filter((bot) => includeDisabled || bot.enabled)
          .map((bot) => ({
            id: bot.id,
            name: bot.name,
            kind: bot.kind,
            enabled: bot.enabled,
            instructionsPreview: previewInstructions(bot.instructions),
            ...(bot.brainPath === undefined ? {} : { brainPath: bot.brainPath }),
            ...(bot.latestThreadId === undefined ? {} : { latestThreadId: bot.latestThreadId }),
            modelSelection: bot.modelSelection,
          })),
      };
    }),
  ),

  [BOT_CREATE_TOOL]: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const bots = yield* BotService.BotService;
      const botThreads = yield* BotThreads.BotThreads;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      if (scope.thread !== undefined) {
        if (scope.thread.subagent === true) {
          return yield* denied("Subagent threads cannot create bots.");
        }
        const callerShell = yield* threads
          .getThreadShell(scope.thread.threadId)
          .pipe(Effect.mapError(unavailable));
        if (callerShell?.lineage.relationshipToParent === "subagent") {
          return yield* denied("Subagent threads cannot create bots.");
        }
      }

      let modelSelection = params.modelSelection;
      if (modelSelection === undefined) {
        if (scope.thread === undefined) {
          return yield* invalid(
            "Pass `modelSelection` (instanceId and model) when creating a bot from outside a bot thread.",
          );
        }
        const callerBot = yield* botThreads
          .forThread(scope.thread.threadId)
          .pipe(Effect.mapError(botThreadsFailure));
        if (callerBot === undefined) {
          return yield* invalid(
            "Pass `modelSelection` (instanceId and model) when creating a bot from a non-bot thread.",
          );
        }
        const listed = yield* bots.list().pipe(Effect.mapError(toFailure));
        const inherited = listed.bots.find((candidate) => candidate.id === callerBot.botId);
        if (inherited === undefined) {
          return yield* invalid(
            "Could not inherit `modelSelection` from the calling bot. Pass `modelSelection` explicitly.",
          );
        }
        modelSelection = inherited.modelSelection;
      }

      const wake = {
        mentions: params.wake?.mentions ?? true,
        directMessages: params.wake?.directMessages ?? true,
        routines: params.wake?.routines ?? false,
      };
      const allow =
        params.allowTools !== undefined
          ? [...params.allowTools]
          : [...DEFAULT_BOT_ALLOW_TOOLS, ...(wake.routines ? [BOT_ROUTINES_MCP_TOOL] : [])];

      const { bot } = yield* bots
        .upsert({
          name: params.name,
          kind: params.kind ?? "personal",
          instructions: params.instructions,
          modelSelection,
          runtimeMode: params.runtimeMode ?? "auto",
          toolPolicy: {
            mcpServers: params.mcpServers === undefined ? [] : [...params.mcpServers],
            allow,
            deny: params.denyTools === undefined ? [] : [...params.denyTools],
          },
          wake,
          enabled: params.enabled ?? true,
        })
        .pipe(Effect.mapError(toFailure));

      return {
        bot: {
          id: bot.id,
          name: bot.name,
          kind: bot.kind,
          enabled: bot.enabled,
          ...(bot.brainPath === undefined ? {} : { brainPath: bot.brainPath }),
          ...(bot.browserProfileId === undefined ? {} : { browserProfileId: bot.browserProfileId }),
          ...(bot.latestThreadId === undefined ? {} : { latestThreadId: bot.latestThreadId }),
        },
      };
    }),
  ),

  [BOT_MESSAGE_TOOL]: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const bots = yield* BotService.BotService;
      const botThreads = yield* BotThreads.BotThreads;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      const callerBot =
        scope.thread === undefined
          ? undefined
          : yield* botThreads
              .forThread(scope.thread.threadId)
              .pipe(Effect.mapError(botThreadsFailure));
      const callerShell =
        scope.thread === undefined
          ? null
          : yield* threads.getThreadShell(scope.thread.threadId).pipe(Effect.mapError(unavailable));

      if (callerBot !== undefined && callerBot.botId === params.botId) {
        return yield* invalid("A bot cannot message itself.");
      }

      let currentHop = 0;
      if (callerBot !== undefined && scope.thread !== undefined) {
        const runId = callerShell?.activeRunId ?? callerShell?.latestRunId ?? null;
        if (runId !== null) {
          const { runs } = yield* threads
            .getThreadRecords(scope.thread.threadId, ["runs"], { runIds: [runId] })
            .pipe(Effect.mapError(unavailable));
          const activeRun = runs.find((run) => run.id === runId);
          if (activeRun !== undefined) {
            const asker = yield* botThreads
              .askerForMessage(scope.thread.threadId, activeRun.userMessageId)
              .pipe(Effect.mapError(botThreadsFailure));
            currentHop = parseBotAskerHop(asker);
          }
        }
      }

      const nextHop = currentHop + 1;
      if (nextHop > MAX_BOT_HOPS) {
        return yield* invalid(
          `Bot-to-bot message hop limit (${MAX_BOT_HOPS}) reached. Reply to the caller or stop instead of forwarding further.`,
        );
      }

      const listed = yield* bots.list().pipe(Effect.mapError(toFailure));
      const target = listed.bots.find((candidate) => candidate.id === params.botId);
      if (target === undefined) {
        return yield* invalid(
          `Bot "${params.botId}" was not found. Call ${BOT_LIST_TOOL} to see available bots.`,
        );
      }

      const conversationKey =
        params.conversationKey ??
        (callerBot !== undefined
          ? `bot-chat:${callerBot.botId}`
          : scope.thread !== undefined
            ? `thread:${scope.thread.threadId}`
            : `client:${scope.client?.sessionId ?? scope.requestNamespace}`);

      const callerSenderId =
        callerBot !== undefined
          ? callerBot.botId
          : scope.thread !== undefined
            ? `thread:${scope.thread.threadId}`
            : `client:${scope.client?.sessionId ?? scope.requestNamespace}`;

      const callerDisplayName =
        callerBot !== undefined
          ? callerBot.name.trim() || callerBot.botId
          : scope.thread !== undefined
            ? callerShell?.title.trim() || `Thread ${scope.thread.threadId}`
            : scope.client?.label.trim() || "MCP client";

      const woken = yield* bots
        .wake({
          botId: target.id,
          channel: BOT_CHANNEL,
          conversationKey,
          asker: {
            channel: BOT_CHANNEL,
            id: formatBotAskerId(callerSenderId, nextHop),
            displayName: callerDisplayName,
          },
          text: params.text,
        })
        .pipe(Effect.mapError(toFailure));

      return {
        botId: target.id,
        botName: target.name,
        threadId: woken.threadId,
        conversationKey: woken.conversationKey,
      };
    }),
  ),
});
