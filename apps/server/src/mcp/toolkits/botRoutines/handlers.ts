import { type BotError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotRoutines from "../../../bots/BotRoutines.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotRoutinesToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const toFailure = (error: BotError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "not-allowed"
        ? "capability_denied"
        : error.reason === "failed"
          ? "orchestration_error"
          : "invalid_request",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(BotRoutinesToolkit, {
  // A bot changes only its own routines, which the service checks; its thread is the caller.
  bot_routines: McpToolAccess.actsAsCaller((params) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const routines = yield* BotRoutines.BotRoutines;
      const threadId = scope.thread?.threadId;
      const botId = threadId === undefined ? undefined : yield* routines.botForThread(threadId);
      if (botId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a bot's own thread can manage its routines.",
        });
      }
      const needTask = () =>
        params.taskId === undefined
          ? Effect.fail(invalid(`\`${params.action}\` needs \`taskId\`.`))
          : Effect.succeed(params.taskId);
      switch (params.action) {
        case "list":
          return { routines: yield* routines.botList(botId).pipe(Effect.mapError(toFailure)) };
        case "save": {
          if (
            params.title === undefined ||
            params.prompt === undefined ||
            params.schedule === undefined
          ) {
            return yield* invalid("`save` needs `title`, `prompt` and `schedule`.");
          }
          const routine = yield* routines
            .botSave(botId, {
              ...(params.taskId === undefined ? {} : { taskId: params.taskId }),
              title: params.title,
              prompt: params.prompt,
              schedule: params.schedule,
              ...(params.timeZone === undefined ? {} : { timeZone: params.timeZone }),
              ...(params.expiresAt === undefined ? {} : { expiresAt: params.expiresAt }),
              ...(params.runsRemaining === undefined
                ? {}
                : { runsRemaining: params.runsRemaining }),
              ...(params.modelOverride === undefined
                ? {}
                : { modelOverride: params.modelOverride }),
              ...(params.costCapUsd === undefined ? {} : { costCapUsd: params.costCapUsd }),
            })
            .pipe(Effect.mapError(toFailure));
          return { routine };
        }
        case "pause":
        case "resume": {
          const taskId = yield* needTask();
          if (params.action === "pause" && params.reason === undefined) {
            return yield* invalid("`pause` needs a `reason`, shown to your owner.");
          }
          const routine = yield* routines
            .botSetEnabled(botId, {
              taskId,
              enabled: params.action === "resume",
              reason: params.reason ?? "resumed",
            })
            .pipe(Effect.mapError(toFailure));
          return { routine };
        }
        case "delete": {
          yield* routines.botDelete(botId, yield* needTask()).pipe(Effect.mapError(toFailure));
          return {};
        }
        case "read_memory": {
          const taskId = yield* needTask();
          return {
            memory: yield* routines.readMemory(botId, taskId).pipe(Effect.mapError(toFailure)),
          };
        }
        case "write_memory": {
          const taskId = yield* needTask();
          yield* routines
            .writeMemory(botId, taskId, params.memory ?? "")
            .pipe(Effect.mapError(toFailure));
          return {};
        }
      }
    }),
  ),
});
