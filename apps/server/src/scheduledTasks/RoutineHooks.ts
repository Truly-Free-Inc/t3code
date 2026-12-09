import type {
  MessageId,
  ModelSelection,
  RoutinePauseBy,
  RunId,
  RuntimeMode,
  ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** What a bot routine's run is launched with, and the thread recorded as the bot's beforehand. */
export interface RoutineLaunch {
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
}

export type RoutineGate =
  | { readonly _tag: "run"; readonly launch?: RoutineLaunch }
  | { readonly _tag: "skip"; readonly reason: string };

export interface RoutinePauseInput {
  readonly by: RoutinePauseBy;
  readonly byRef?: string;
  readonly reason: string;
  readonly detail?: string;
}

export interface RoutineRunFinished {
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly status: "completed" | "failed" | "interrupted" | "cancelled" | "rolled_back";
  readonly error: string | null;
}

/**
 * What bots add to their scheduled tasks. The scheduler calls these only for tasks with a
 * `botId`; bots provide them, so the scheduler never depends on bots. The default does nothing.
 */
export interface RoutineHooksShape {
  /** Before a run is marked running: refuse it, or say how to launch its fresh thread. */
  readonly beforeRun: (input: {
    readonly task: ScheduledTask;
    readonly messageId: MessageId;
    /** The bound thread, or the one the launch will create when `launch` is returned. */
    readonly boundThreadId: ThreadId | null;
  }) => Effect.Effect<RoutineGate>;
  /** The run's message went out (threadId set) or failed to (null). */
  readonly runDispatched: (input: {
    readonly task: ScheduledTask;
    readonly messageId: MessageId;
    readonly startedAt: string;
    readonly threadId: ThreadId | null;
    readonly error: string | null;
  }) => Effect.Effect<void>;
  /** The run reached a terminal state. A returned pause stops the routine. */
  readonly runFinished: (
    input: RoutineRunFinished,
  ) => Effect.Effect<{ readonly pause?: RoutinePauseInput }>;
  /** A routine was paused or resumed; a pause is recorded unless one is already open. */
  readonly enabledChanged: (input: {
    readonly task: ScheduledTask;
    readonly enabled: boolean;
    readonly pause: RoutinePauseInput;
  }) => Effect.Effect<void>;
  /** A one-off routine used up its runs or expired and deleted itself. */
  readonly removed: (input: {
    readonly task: ScheduledTask;
    readonly reason: "expired" | "runs_used";
  }) => Effect.Effect<void>;
}

export const noRoutineHooks: RoutineHooksShape = {
  beforeRun: () => Effect.succeed({ _tag: "run" }),
  runDispatched: () => Effect.void,
  runFinished: () => Effect.succeed({}),
  enabledChanged: () => Effect.void,
  removed: () => Effect.void,
};

export class RoutineHooks extends Context.Reference<RoutineHooksShape>(
  "t3/scheduledTasks/RoutineHooks",
  { defaultValue: () => noRoutineHooks },
) {}
