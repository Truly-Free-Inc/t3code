import { type BotError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMemory from "../../../bots/BotMemory.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotMemoryToolkit } from "./tools.ts";

const toFailure = (error: BotError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "failed"
        ? "orchestration_error"
        : error.reason === "invalid"
          ? "invalid_request"
          : "capability_denied",
    message: error.message,
  });

const caller = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Bot memory");
  return { threadId: thread.threadId, memory: yield* BotMemory.BotMemory };
});

export const layer = McpToolAccess.toLayer(BotMemoryToolkit, {
  t3_bot_remember: McpToolAccess.actsAsCaller((entry) =>
    Effect.gen(function* () {
      const { threadId, memory } = yield* caller;
      yield* memory.remember(threadId, entry).pipe(Effect.mapError(toFailure));
      return { saved: true };
    }),
  ),
  t3_bot_recall: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { threadId, memory } = yield* caller;
      return { memories: yield* memory.recall(threadId, query).pipe(Effect.mapError(toFailure)) };
    }),
  ),
  t3_bot_forget: McpToolAccess.actsAsCaller(({ key }) =>
    Effect.gen(function* () {
      const { threadId, memory } = yield* caller;
      return { deleted: yield* memory.forget(threadId, key).pipe(Effect.mapError(toFailure)) };
    }),
  ),
});
