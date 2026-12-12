import { assert, it } from "@effect/vitest";
import type { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotGateway from "./BotGateway.ts";
import * as KevBinding from "./KevBinding.ts";
import * as TruSphereGateway from "./TruSphereGateway.ts";

const BASE = "https://trusphere.example.test";

interface World {
  readonly sent: Array<{ url: string; body: string; headers: Record<string, string> }>;
  readonly secrets: Map<string, string>;
  signedIn: boolean;
}

const harness = (world: World, truSphereUrl: string) =>
  TruSphereGateway.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerSettings.layerTest({ teamRelayTruSphereUrl: truSphereUrl }),
        Layer.succeed(
          KevBinding.KevBinding,
          KevBinding.KevBinding.of({
            bind: () => Effect.void,
            forget: Effect.void,
            authorize: ({ bot }) =>
              Effect.succeed(
                world.signedIn ? Option.some({ authorization: `Nostr for ${bot}` }) : Option.none(),
              ),
          }),
        ),
        // Only the client-secret store of BotGateway is used here.
        Layer.succeed(BotGateway.BotGateway, {
          saveClientSecret: (botId: BotId, value: string) =>
            Effect.sync(() => void world.secrets.set(botId, value)),
          hasClientSecret: (botId: BotId) => Effect.sync(() => world.secrets.has(botId)),
          removeClientSecret: (botId: BotId) => Effect.sync(() => void world.secrets.delete(botId)),
        } as unknown as BotGateway.BotGateway["Service"]),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              const body = request.body._tag === "Uint8Array" ? request.body.body : undefined;
              world.sent.push({
                url: request.url,
                body: body === undefined ? "" : new TextDecoder().decode(body),
                headers: request.headers,
              });
              const n = world.sent.length;
              return HttpClientResponse.fromWeb(
                request,
                Response.json({
                  success: true,
                  data: {
                    clientId: `tsg-${n}`,
                    clientSecret: `secret-${n}`,
                    ownerEmail: "o@x.test",
                  },
                }),
              );
            }),
          ),
        ),
      ),
    ),
  );

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM bot`;
  yield* sql`DELETE FROM bot_trusphere_gateway`;
  const bots = [
    ["bot:team", "Team helper", "team", 1, null],
    ["bot:off", "Off helper", "personal", 0, null],
    ["bot:custom", "Custom helper", "team", 1, '{"name":"ops"}'],
  ] as const;
  for (const [id, name, kind, enabled, gateway] of bots) {
    yield* sql`
      INSERT INTO bot (bot_id, name, kind, owner, instructions, rules_rev, model_selection_json,
        runtime_mode, project_id, workspace_strategy_json, tool_policy_json, wake_json, enabled,
        created_at, updated_at, gateway_json)
      VALUES (${id}, ${name}, ${kind}, 'owner', '', 1,
        '{"instanceId":"claudeAgent","model":"claude-haiku-4-5"}', 'approval-required',
        'project-1', '{"type":"root"}', '{"mcpServers":[],"allow":[],"deny":[]}',
        '{"mentions":true,"directMessages":true,"routines":false}', ${enabled},
        '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z', ${gateway})
    `;
  }
  // An enrollment left from before the owner set a custom gateway.
  yield* sql`
    INSERT INTO bot_trusphere_gateway (bot_id, base_url, client_id, mcp_url, token_url,
      owner_email, provisioned_at)
    VALUES ('bot:custom', ${BASE}, 'old', 'x', 'y', NULL, '2026-12-09T00:00:00.000Z')
  `;
});

const enrolled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly bot_id: string;
    readonly client_id: string;
    readonly mcp_url: string;
  }>`
    SELECT bot_id, client_id, mcp_url FROM bot_trusphere_gateway ORDER BY bot_id
  `;
});

it.layer(SqlitePersistence.layerMemory)("TruSphereGateway", (it) => {
  it.effect("enrolls each enabled bot without a custom gateway, once, while signed in", () =>
    Effect.gen(function* () {
      yield* seed;
      const world: World = { sent: [], secrets: new Map(), signedIn: true };
      const sweep = Effect.flatMap(TruSphereGateway.TruSphereGateway, (g) => g.sweep).pipe(
        Effect.provide(harness(world, `${BASE}/`)),
      );
      yield* sweep;
      assert.deepStrictEqual(
        world.sent.map((sent) => [sent.url, JSON.parse(sent.body), sent.headers["authorization"]]),
        [
          [
            `${BASE}/api/v1/bots/bot%3Ateam/gateway/provision`,
            { name: "Team helper", kind: "team" },
            "Nostr for bot:team",
          ],
        ],
      );
      assert.deepStrictEqual(yield* enrolled, [
        {
          bot_id: "bot:team",
          client_id: "tsg-1",
          mcp_url: `${BASE}/mcp/gateway/bots/bot%3Ateam`,
        },
      ]);
      assert.deepStrictEqual([...world.secrets], [["bot:team", "secret-1"]]);

      // Already enrolled: nothing new. A client TruSphere rejected (secret gone) enrolls again.
      yield* sweep;
      assert.lengthOf(world.sent, 1);
      world.secrets.clear();
      yield* sweep;
      assert.lengthOf(world.sent, 2);
      assert.strictEqual((yield* enrolled)[0]?.client_id, "tsg-2");

      // Not bound to TruSphere: a new bot waits, nothing is sent.
      world.signedIn = false;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE bot SET enabled = 1 WHERE bot_id = 'bot:off'`;
      const outcome = yield* Effect.flatMap(TruSphereGateway.TruSphereGateway, (g) =>
        g.enroll("bot:off" as BotId),
      ).pipe(Effect.provide(harness(world, BASE)));
      assert.strictEqual(outcome, "not-signed-in");
      assert.lengthOf(world.sent, 2);
    }),
  );

  it.effect("drops enrollments and their secrets once TruSphere is no longer set", () =>
    Effect.gen(function* () {
      yield* seed;
      const world: World = { sent: [], secrets: new Map(), signedIn: true };
      yield* Effect.flatMap(TruSphereGateway.TruSphereGateway, (g) => g.sweep).pipe(
        Effect.provide(harness(world, BASE)),
      );
      assert.lengthOf(yield* enrolled, 1);
      yield* Effect.flatMap(TruSphereGateway.TruSphereGateway, (g) => g.sweep).pipe(
        Effect.provide(harness(world, "")),
      );
      assert.lengthOf(yield* enrolled, 0);
      assert.strictEqual(world.secrets.size, 0);
    }),
  );
});
