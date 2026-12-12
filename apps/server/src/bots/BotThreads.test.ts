import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotThreads from "./BotThreads.ts";
import { botBuiltInTools } from "./toolPolicy.ts";

const layer = BotThreads.layerWithProjections.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layerDigest),
);

it.effect(
  "offers question cards in the owner's chat without stalling channel or routine turns",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threads = yield* BotThreads.BotThreads;
      yield* sql`
      INSERT INTO bot (bot_id, name, kind, owner, instructions, rules_rev, model_selection_json,
        runtime_mode, project_id, workspace_strategy_json, tool_policy_json, wake_json, enabled,
        created_at, updated_at)
      VALUES ('bot:helper', 'Helper', 'team', 'owner', '', 1, '{}', 'full-access', 'p',
        '{"type":"root"}', '{"mcpServers":[],"allow":["Read"],"deny":[]}', '{}', 1,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `;
      const threadId = ThreadId.make("thread:helper");
      yield* sql`
      INSERT INTO bot_conversation VALUES
        ('bot:helper', 't3', 'onboarding', ${threadId}, '{}', CURRENT_TIMESTAMP)
    `;
      const tools = Effect.gen(function* () {
        const policy = yield* threads.forThread(threadId);
        return botBuiltInTools(policy!.toolPolicy, ["Read", "AskUserQuestion"]);
      });
      assert.deepStrictEqual(yield* tools, ["Read", "AskUserQuestion"]);
      yield* sql`UPDATE bot_conversation SET channel = 'team-relay'`;
      assert.deepStrictEqual(yield* tools, ["Read"]);
      yield* sql`UPDATE bot_conversation SET channel = 't3', conversation_key = 'routine:1'`;
      assert.deepStrictEqual(yield* tools, ["Read"]);
      yield* sql`UPDATE bot_conversation SET conversation_key = 'main'`;
      yield* sql`UPDATE bot SET tool_policy_json = '{"mcpServers":[],"allow":["Read"],"deny":["AskUserQuestion"]}'`;
      assert.deepStrictEqual(yield* tools, ["Read"]);
    }).pipe(Effect.provide(layer)),
);
