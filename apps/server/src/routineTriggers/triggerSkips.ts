import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { LoopGuardReason } from "./loopGuard.ts";

/**
 * An event a routine did not run for. Loop-guard skips use reason `loop_guard`, the pause reason
 * docs/bots.md names, with which guard tripped as the detail. Never holds message text.
 */
export interface TriggerSkip {
  readonly taskId: string;
  readonly botId?: string | undefined;
  readonly triggerType: string;
  readonly reason: "loop_guard" | "filtered" | "start_failed";
  readonly detail?: string | undefined;
  readonly at: string;
}

export const recordTriggerSkip = Effect.fn("RoutineTriggers.recordSkip")(function* (
  skip: TriggerSkip,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO routine_trigger_skip (at, task_id, bot_id, trigger_type, reason, detail)
    VALUES (${skip.at}, ${skip.taskId}, ${skip.botId ?? null}, ${skip.triggerType},
      ${skip.reason}, ${skip.detail ?? null})
  `;
  yield* Effect.logInfo("routine trigger skipped", {
    taskId: skip.taskId,
    triggerType: skip.triggerType,
    reason: skip.reason,
    detail: skip.detail,
  });
});

export const loopGuardSkip = (
  input: Omit<TriggerSkip, "reason" | "detail">,
  guard: LoopGuardReason,
): TriggerSkip => ({ ...input, reason: "loop_guard", detail: guard });
