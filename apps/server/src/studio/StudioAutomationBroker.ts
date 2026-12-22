import type {
  StudioAppId,
  StudioAutomationConnectInput,
  StudioAutomationReportInput,
  StudioAutomationRespondInput,
  StudioAutomationStreamEvent,
  StudioError,
  StudioHostStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

/** Why an agent's Studio request did not run; each message says what to do next. */
export class StudioAutomationError extends Schema.TaggedError<StudioAutomationError>()(
  "StudioAutomationError",
  {
    reason: Schema.Literals([
      "no-host",
      "not-open",
      "unsupported",
      "timeout",
      "disconnected",
      "app-error",
    ]),
    message: Schema.String,
  },
) {}

export interface StudioAutomationInvokeInput {
  /** The calling agent's thread; hosts showing Studio beside it are preferred. */
  readonly threadId: string | null;
  readonly operation: "status" | "open" | "request";
  readonly appId?: StudioAppId;
  readonly path?: string;
  readonly method?: string;
  readonly params?: unknown;
  readonly timeoutMs?: number;
}

/**
 * Routes agents' Studio requests to a connected Hub window and awaits its answer. Hosts are web
 * or desktop windows with Studio on; see StudioAutomationRequest in contracts for the operations.
 * Routing prefers, in order: a host showing Studio for `threadId`, any host showing Studio, the
 * focused host, the most recently connected host. `open` may go to a host not showing Studio.
 */
export class StudioAutomationBroker extends Context.Service<
  StudioAutomationBroker,
  {
    readonly connect: (
      input: StudioAutomationConnectInput,
    ) => Stream.Stream<StudioAutomationStreamEvent, StudioError>;
    readonly report: (input: StudioAutomationReportInput) => Effect.Effect<void>;
    readonly respond: (input: StudioAutomationRespondInput) => Effect.Effect<void>;
    readonly invoke: (
      input: StudioAutomationInvokeInput,
    ) => Effect.Effect<unknown, StudioAutomationError>;
    /** The statuses hosts last reported, for tools that only read. */
    readonly hosts: Effect.Effect<ReadonlyArray<StudioHostStatus>>;
  }
>()("t3/studio/StudioAutomationBroker") {}
