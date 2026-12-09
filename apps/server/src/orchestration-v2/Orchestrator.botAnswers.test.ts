import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import * as BotThreads from "../bots/BotThreads.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for answers"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const botThreadId = ThreadId.make("thread:bot-answer");
const plainThreadId = ThreadId.make("thread:plain-answer");
const sessionId = ProviderSessionId.make("session:bot-answer");
const requestIdFor = (threadId: ThreadId) => RuntimeRequestId.make(`request:${threadId}`);

const authorizeCalls = Ref.makeUnsafe<Array<ThreadId>>([]);
const layerBotThreads = Layer.mock(BotThreads.BotThreads)({
  authorizeAnswer: (threadId, requestId) =>
    Ref.update(authorizeCalls, (all) => [...all, threadId]).pipe(
      Effect.andThen(
        threadId === botThreadId
          ? Effect.fail(new BotThreads.BotAnswerRefusedError({ threadId, requestId }))
          : Effect.succeed(false),
      ),
    ),
});

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "bot-answers" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ).pipe(Layer.provide(layerBotThreads)),
);

const threadWithPendingRequest = Effect.fn("test.threadWithPendingRequest")(function* (
  threadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:bot-answer"),
    title: "Bot",
    modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "server",
  });
  yield* projections.apply({
    id: EventId.make(`session:${threadId}`),
    type: "provider-session.attached",
    threadId,
    occurredAt: now,
    payload: {
      id: sessionId,
      driver: adapter.driver,
      providerInstanceId: instanceId,
      status: "ready",
      cwd: "/repo",
      model: modelSelection.model,
      capabilities: CodexProviderCapabilitiesV2,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`request:${threadId}`),
    type: "runtime-request.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: requestIdFor(threadId),
      nodeId: NodeId.make(`node:${threadId}`),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "command",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: sessionId },
      createdAt: now,
      resolvedAt: null,
    },
  });
});

it.effect("refuses an answer to a bot's request that the bot did not grant", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* threadWithPendingRequest(botThreadId);
    yield* threadWithPendingRequest(plainThreadId);

    const commandId = CommandId.make("respond:bot-answer");
    const refused = yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId: botThreadId,
        requestId: requestIdFor(botThreadId),
        decision: "accept",
      })
      .pipe(Effect.result);
    assert.isTrue(Result.isFailure(refused));
    assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    const bot = yield* projections.getThreadProjection(botThreadId);
    assert.equal(bot.runtimeRequests[0]?.status, "pending");

    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("respond:plain-answer"),
      threadId: plainThreadId,
      requestId: requestIdFor(plainThreadId),
      decision: "accept",
    });
    const plain = yield* projections.getThreadProjection(plainThreadId);
    assert.equal(plain.runtimeRequests[0]?.status, "resolved");
    assert.deepEqual(yield* Ref.get(authorizeCalls), [botThreadId, plainThreadId]);
  }).pipe(Effect.provide(layerTest)),
);
