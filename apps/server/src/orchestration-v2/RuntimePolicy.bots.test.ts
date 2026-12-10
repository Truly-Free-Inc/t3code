import { assert, it } from "@effect/vitest";
import {
  BotId,
  type OrchestrationV2AppThread,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotThreads from "../bots/BotThreads.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const botThreadId = ThreadId.make("thread:bot");
const plainThreadId = ThreadId.make("thread:plain");

const thread = (id: ThreadId) =>
  ({ id, runtimeMode: "full-access", interactionMode: "default" }) as OrchestrationV2AppThread;

const toolPolicy = { mcpServers: [], allow: ["Read"], deny: [] };

const gateway = {
  name: "ops",
  mcpUrl: "https://gateway.example.test/mcp",
  tokenUrl: "https://gateway.example.test/oauth/token",
  clientId: "bot-client",
  subjectTokenType: "urn:example:asker-email",
  extraParams: [],
};

const layer = (
  enabled = true,
  withGateway = false,
  bot: Partial<BotThreads.BotThreadPolicy> = {},
) =>
  RuntimePolicy.layerEnforcingBotPolicy.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          RuntimePolicy.RuntimePolicyV2,
          RuntimePolicy.RuntimePolicyV2.of({
            resolve: ({ thread }) =>
              Effect.succeed(
                ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  runtimeMode: thread.runtimeMode,
                  interactionMode: "default",
                  cwd: "/repo",
                }),
              ),
          }),
        ),
        Layer.mock(BotThreads.BotThreads)({
          forThread: (threadId) =>
            Effect.succeed(
              threadId === botThreadId
                ? {
                    botId: BotId.make("bot-1"),
                    name: "Virginia",
                    kind: "personal" as const,
                    enabled,
                    toolPolicy,
                    instructions: "Answer briefly.",
                    rulesRev: 1,
                    ...(withGateway ? { gateway } : {}),
                    ...bot,
                  }
                : undefined,
            ),
        }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          get: (instanceId) =>
            Effect.succeed({
              getCapabilities: () =>
                Effect.succeed({
                  toolPolicy: { enforcement: instanceId === claude ? "native" : "none" },
                } as never),
            } as never),
        }),
      ),
    ),
  );

const resolve = (threadId: ThreadId, instanceId = claude) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    return yield* policy.resolve({
      thread: thread(threadId),
      modelSelection: { instanceId, model: "model" },
    });
  });

it.effect("leaves threads that are not a bot's alone", () =>
  Effect.gen(function* () {
    const policy = yield* resolve(plainThreadId);
    assert.strictEqual(policy.runtimeMode, "full-access");
    assert.isUndefined(policy.bot);
  }).pipe(Effect.provide(layer())),
);

it.effect("runs a bot's turn asking before writes, with its policy and instructions", () =>
  Effect.gen(function* () {
    const policy = yield* resolve(botThreadId);
    assert.strictEqual(policy.runtimeMode, "approval-required");
    assert.deepStrictEqual(policy.bot?.toolPolicy, toolPolicy);
    const instructions = policy.bot?.instructions ?? "";
    assert.include(instructions, "You are Virginia, a personal bot running in T3 Code");
    assert.include(instructions, "t3_bot_skill_propose");
    assert.notInclude(instructions, "bot_routines");
    assert.isTrue(instructions.endsWith("## Your standing instructions\n\nAnswer briefly."));
    assert.notInclude(instructions, "## Your brain workspace");
  }).pipe(Effect.provide(layer())),
);

it.effect("tells a bot with blank instructions who it is, and about routines it may manage", () =>
  Effect.gen(function* () {
    const instructions = (yield* resolve(botThreadId)).bot?.instructions ?? "";
    assert.include(instructions, "You are a team bot running in T3 Code");
    assert.include(instructions, "bot_routines");
    assert.notInclude(instructions, "## Your standing instructions");
  }).pipe(
    Effect.provide(
      layer(true, false, {
        name: " ",
        kind: "team",
        instructions: "",
        toolPolicy: { mcpServers: ["t3-code"], allow: ["mcp__t3-code__*"], deny: [] },
      }),
    ),
  ),
);

it.effect("tells a bot with a brain folder how to use it", () =>
  Effect.gen(function* () {
    const instructions = (yield* resolve(botThreadId)).bot?.instructions ?? "";
    assert.include(instructions, "## Your brain workspace");
    assert.include(instructions, "(/t3/bots/virginia-bot1) is your own private brain folder");
    assert.include(instructions, "`MEMORY.md`");
    assert.include(instructions, "`journal/`");
  }).pipe(Effect.provide(layer(true, false, { brainPath: "/t3/bots/virginia-bot1" }))),
);

it.effect("refuses a bot's turn on a provider that cannot fence its tools", () =>
  Effect.gen(function* () {
    const error = yield* resolve(botThreadId, codex).pipe(Effect.flip);
    assert.strictEqual(error._tag, "RuntimePolicyBotRefusedError");
  }).pipe(Effect.provide(layer())),
);

it.effect("refuses a turn for a bot that is turned off", () =>
  Effect.gen(function* () {
    const error = yield* resolve(botThreadId).pipe(Effect.flip);
    assert.strictEqual(error._tag, "RuntimePolicyBotRefusedError");
  }).pipe(Effect.provide(layer(false))),
);

it.effect("attaches a bot's gateway server while its tools still need an allow glob", () =>
  Effect.gen(function* () {
    const policy = yield* resolve(botThreadId);
    assert.deepStrictEqual(policy.bot?.toolPolicy, { ...toolPolicy, mcpServers: ["ops"] });
    assert.include(policy.bot?.instructions ?? "", "Answer briefly.");
    assert.include(policy.bot?.instructions ?? "", "BOT_HARD_NO");
  }).pipe(Effect.provide(layer(true, true))),
);
