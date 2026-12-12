import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamRelay from "../teamRelay/TeamRelay.ts";
import { TRUSPHERE_GATEWAY_SECRET } from "./BotGateway.ts";
import * as KevBinding from "./KevBinding.ts";
import * as TruSphereGateway from "./TruSphereGateway.ts";

const BASE = "https://trusphere.example.test";
const ISSUER = "https://api.trusphere.example.test";

interface World {
  readonly sent: Array<{ url: string; body: string; headers: Record<string, string> }>;
  readonly secrets: Map<string, string>;
  signedIn: boolean;
  reply: (n: number) => Response;
}

/** TruSphere's `POST /api/v1/mcp-gateway/provision` reply (TSP-435). */
const provisioned = (n: number, overrides: Record<string, unknown> = {}) =>
  Response.json(
    {
      success: true,
      data: {
        botId: "bc_1",
        clientId: "bc_1",
        clientSecret: `secret-${n}`,
        kind: "personal",
        tokenUrl: `${ISSUER}/oauth/token`,
        gatewayUrl: `${ISSUER}/mcp/gateway/bots/bc_1`,
        grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
        subjectTokenType: "urn:trusphere:params:oauth:token-type:asker-email",
        ...overrides,
      },
    },
    { status: n === 1 ? 201 : 200 },
  );

const newWorld = (): World => ({
  sent: [],
  secrets: new Map(),
  signedIn: true,
  reply: (n) => provisioned(n),
});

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
                world.signedIn
                  ? Option.some({ authorization: "Nostr signed", "x-kev-binding": "b", bot })
                  : Option.none(),
              ),
          }),
        ),
        // Only the relay identity's email is read here.
        Layer.succeed(TeamRelay.TeamRelay, {
          status: Effect.succeed({
            state: "connected",
            identity: { personId: "p1", email: "owner@example.test", displayName: "O" },
          }),
        } as unknown as TeamRelay.TeamRelay["Service"]),
        Layer.succeed(ServerSecretStore.ServerSecretStore, {
          get: (name: string) =>
            Effect.sync(() =>
              Option.map(Option.fromNullishOr(world.secrets.get(name)), (value) =>
                new TextEncoder().encode(value),
              ),
            ),
          set: (name: string, value: Uint8Array) =>
            Effect.sync(() => void world.secrets.set(name, new TextDecoder().decode(value))),
          remove: (name: string) => Effect.sync(() => void world.secrets.delete(name)),
        } as unknown as ServerSecretStore.ServerSecretStore["Service"]),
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
              return HttpClientResponse.fromWeb(request, world.reply(world.sent.length));
            }),
          ),
        ),
      ),
    ),
  );

const sweep = (world: World, truSphereUrl = BASE) =>
  Effect.flatMap(TruSphereGateway.TruSphereGateway, (gateway) => gateway.sweep).pipe(
    Effect.provide(harness(world, truSphereUrl)),
  );

const seed = (bots: ReadonlyArray<readonly [string, number, string | null]>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM bot`;
    yield* sql`DELETE FROM trusphere_gateway_client`;
    for (const [id, enabled, gateway] of bots) {
      yield* sql`
        INSERT INTO bot (bot_id, name, kind, owner, instructions, rules_rev, model_selection_json,
          runtime_mode, project_id, workspace_strategy_json, tool_policy_json, wake_json, enabled,
          created_at, updated_at, gateway_json)
        VALUES (${id}, ${id}, 'team', 'owner', '', 1,
          '{"instanceId":"claudeAgent","model":"claude-haiku-4-5"}', 'approval-required',
          'project-1', '{"type":"root"}', '{"mcpServers":[],"allow":[],"deny":[]}',
          '{"mentions":true,"directMessages":true,"routines":false}', ${enabled},
          '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z', ${gateway})
      `;
    }
  });

const client = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<Record<string, string | null>>`
    SELECT base_url, trusphere_bot_id, client_id, mcp_url, token_url, subject_token_type,
      owner_email
    FROM trusphere_gateway_client
  `;
});

it.layer(SqlitePersistence.layerMemory)("TruSphereGateway", (it) => {
  it.effect("provisions this server's one gateway client, signed with its Kev binding", () =>
    Effect.gen(function* () {
      yield* seed([
        ["bot:a", 1, null],
        ["bot:b", 1, null],
      ]);
      const world = newWorld();
      yield* sweep(world, `${BASE}/`);
      assert.lengthOf(world.sent, 1);
      const sent = world.sent[0]!;
      assert.strictEqual(sent.url, `${BASE}/api/v1/mcp-gateway/provision`);
      assert.strictEqual(sent.headers["authorization"], "Nostr signed");
      assert.strictEqual(sent.headers["x-kev-binding"], "b");
      // Each machine gets its own client: TruSphere rotates the secret of a client provisioned again.
      assert.deepStrictEqual(Object.keys(JSON.parse(sent.body)), ["deviceLabel"]);
      assert.deepStrictEqual(yield* client, [
        {
          base_url: BASE,
          trusphere_bot_id: "bc_1",
          client_id: "bc_1",
          mcp_url: `${ISSUER}/mcp/gateway/bots/bc_1`,
          token_url: `${ISSUER}/oauth/token`,
          subject_token_type: "urn:trusphere:params:oauth:token-type:asker-email",
          owner_email: "owner@example.test",
        },
      ]);
      assert.deepStrictEqual([...world.secrets], [[TRUSPHERE_GATEWAY_SECRET, "secret-1"]]);

      // Provisioning again would rotate the secret, so a client that has one is left alone.
      yield* sweep(world);
      assert.lengthOf(world.sent, 1);
      // TruSphere rejected the client (its secret was dropped): provision, and so rotate, again.
      world.secrets.clear();
      yield* sweep(world);
      assert.lengthOf(world.sent, 2);
      assert.strictEqual(world.secrets.get(TRUSPHERE_GATEWAY_SECRET), "secret-2");
    }),
  );

  it.effect("asks for no client while no bot would use one, or this server isn't bound", () =>
    Effect.gen(function* () {
      yield* seed([
        ["bot:off", 0, null],
        ["bot:custom", 1, '{"name":"ops"}'],
      ]);
      const world = newWorld();
      yield* sweep(world);
      assert.lengthOf(world.sent, 0);

      yield* seed([["bot:a", 1, null]]);
      world.signedIn = false;
      yield* sweep(world);
      assert.lengthOf(world.sent, 0);
      assert.lengthOf(yield* client, 0);
    }),
  );

  it.effect("keeps nothing from a reply that points the gateway off TruSphere's https", () =>
    Effect.gen(function* () {
      yield* seed([["bot:a", 1, null]]);
      for (const overrides of [
        { gatewayUrl: "http://evil.example.test/mcp/gateway/bots/bc_1" },
        { tokenUrl: "http://evil.example.test/oauth/token" },
        { success: false },
      ]) {
        const world = newWorld();
        world.reply = (n) =>
          "success" in overrides
            ? Response.json({ success: false, code: "BOT_DISABLED", error: "off" }, { status: 403 })
            : provisioned(n, overrides);
        yield* sweep(world);
        assert.lengthOf(world.sent, 1);
        assert.lengthOf(yield* client, 0);
        assert.strictEqual(world.secrets.size, 0);
      }
    }),
  );

  it.effect("drops the client and its secret once TruSphere is no longer set", () =>
    Effect.gen(function* () {
      yield* seed([["bot:a", 1, null]]);
      const world = newWorld();
      yield* sweep(world);
      assert.lengthOf(yield* client, 1);
      yield* sweep(world, "");
      assert.lengthOf(yield* client, 0);
      assert.strictEqual(world.secrets.size, 0);
    }),
  );
});
