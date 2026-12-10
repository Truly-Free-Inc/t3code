import {
  isRuntimeModeAbove,
  managedRuntimeModeCeilingMessage,
  ModelSelection,
  OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BotThreads from "../bots/BotThreads.ts";
import { botToolAllowed, mcpToolName, T3_MCP_SERVER_NAME } from "../bots/toolPolicy.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

/** A bot's thread may not run: the bot is off or deleted, or its provider cannot fence its tools. */
export class RuntimePolicyBotRefusedError extends Schema.TaggedError<RuntimePolicyBotRefusedError>()(
  "RuntimePolicyBotRefusedError",
  {
    threadId: ThreadId,
    reason: Schema.Literals(["bot-disabled", "provider-cannot-enforce-tool-policy"]),
  },
) {
  override get message(): string {
    return this.reason === "bot-disabled"
      ? "This bot is turned off, so its thread cannot run."
      : "This bot's provider cannot keep tools outside the bot's policy from the model, so the bot does not run on it. Switch the thread to a Claude model.";
  }
}

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
  RuntimePolicyBotRefusedError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterV2RuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

export function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: OrchestrationV2AppThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

/** Who the bot is and what its fence allows, ahead of its owner's standing instructions. */
const botInstructions = (bot: BotThreads.BotThreadPolicy): string => {
  const routines = botToolAllowed(bot.toolPolicy, mcpToolName(T3_MCP_SERVER_NAME, "bot_routines"));
  const identity = [
    `${bot.name.trim() === "" ? "You are a" : `You are ${bot.name.trim()}, a`} ${bot.kind} bot running in T3 Code, not a general coding session unless your standing instructions make you one. Take on your name and the persona your instructions give you. Don't report repository, git or branch status unless asked or your instructions call for it.`,
    `You run in a fenced thread: only your configured tools are available, and actions that need approval go to the person who asked. You can propose new or updated skills for yourself with t3_bot_skill_propose; your owner reviews them before they take effect.${routines ? " You can inspect and manage your own scheduled routines with bot_routines." : ""}`,
    ...(bot.gateway === undefined
      ? []
      : [
          `Tools from the ${bot.gateway.name} MCP server act for the person who asked this turn, with their access. If one refuses with BOT_HARD_NO or BOT_TOOL_NOT_ALLOWED, the refusal is final: tell the person this bot may not do that, and don't retry it or reach the same result another way.`,
        ]),
  ];
  const standing = bot.instructions.trim();
  const brain =
    bot.brainPath === undefined
      ? []
      : [
          "## Your brain workspace",
          [
            `Your working directory (${bot.brainPath}) is your own private brain folder, not a code repository.`,
            "Layout: `BRAIN.md` (index), `MEMORY.md` (durable preferences, facts, and learnings), `notes/` (working notes, research, drafts), and `journal/` (dated `YYYY-MM-DD.md` logs and self-improvement reflections).",
            "Check `MEMORY.md` when prior context or preferences matter, save durable learnings there, use `notes/` for working scratchpads, and record meaningful takeaways in `journal/`.",
          ].join(" "),
        ];
  return [
    "## You are a T3 Code bot",
    ...identity,
    ...brain,
    ...(standing === "" ? [] : ["## Your standing instructions", standing]),
  ].join("\n\n");
};

/**
 * Lays a bot's rules over another runtime policy. A bot's thread is an ordinary thread whose mode
 * and model can change, so every turn is checked here rather than once at wake: it asks before
 * writes, carries the bot's tool policy and instructions, and runs only where the adapter fences.
 */
export const layerEnforcingBotPolicy: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ProviderAdapterRegistry.ProviderAdapterRegistryV2
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const bots = yield* Effect.serviceOption(BotThreads.BotThreads);
    const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    if (Option.isNone(bots)) return base;
    const resolveError =
      (input: Parameters<RuntimePolicyV2Shape["resolve"]>[0]) => (cause: unknown) =>
        new RuntimePolicyResolveError({
          projectId: input.thread.projectId,
          providerInstanceId: input.modelSelection.instanceId,
          cause,
        });
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveForBot")(function* (input) {
        const bot = yield* bots.value
          .forThread(input.thread.id)
          .pipe(Effect.mapError(resolveError(input)));
        if (bot === undefined) return yield* base.resolve(input);
        if (!bot.enabled) {
          return yield* new RuntimePolicyBotRefusedError({
            threadId: input.thread.id,
            reason: "bot-disabled",
          });
        }
        const capabilities = yield* adapters.get(input.modelSelection.instanceId).pipe(
          Effect.flatMap((adapter) => adapter.getCapabilities()),
          Effect.mapError(resolveError(input)),
        );
        if (capabilities.toolPolicy.enforcement !== "native") {
          return yield* new RuntimePolicyBotRefusedError({
            threadId: input.thread.id,
            reason: "provider-cannot-enforce-tool-policy",
          });
        }
        const thread = { ...input.thread, runtimeMode: "approval-required" as const };
        const policy = yield* base.resolve({ ...input, thread });
        return ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          ...policy,
          runtimeMode: "approval-required",
          bot:
            bot.gateway === undefined
              ? { toolPolicy: bot.toolPolicy, instructions: botInstructions(bot) }
              : {
                  // The gateway's server is the bot's own; its tools still need an allow glob.
                  toolPolicy: {
                    ...bot.toolPolicy,
                    mcpServers: [
                      ...bot.toolPolicy.mcpServers.filter((name) => name !== bot.gateway!.name),
                      bot.gateway.name,
                    ],
                  },
                  instructions: botInstructions(bot),
                  gateway: bot.gateway.name,
                },
        });
      }),
    });
  }),
);

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const cwd =
          input.thread.worktreePath ??
          (yield* projects.get(input.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  cause,
                }),
            ),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new RuntimePolicyResolveError({
                      projectId: input.thread.projectId,
                      providerInstanceId: input.modelSelection.instanceId,
                      cause: "Project not found.",
                    }),
                  ),
                onSome: (project) => Effect.succeed(project.workspaceRoot),
              }),
            ),
          ));
        // The turn can still run in its own cwd, as a single-folder thread does.
        const workspace = yield* workspaceFolders
          .forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        return ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
          interactionMode: input.thread.interactionMode,
          cwd,
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
          ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) =>
              ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
            ),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
