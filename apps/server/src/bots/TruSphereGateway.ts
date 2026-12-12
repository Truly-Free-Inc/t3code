/**
 * Zero-setup enrollment in the TruSphere MCP gateway (mcp-gateway.md §7.1, §8). While this server
 * is signed in to TruSphere, each enabled bot without its own custom gateway gets one TruSphere
 * gateway client: TruSphere provisions it, this server seals the secret in the secret store and
 * records the bot's one endpoint, `<truSphere>/mcp/gateway/bots/<botId>`. BotThreads attaches it.
 */
import type { BotId, BotKind } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";
import * as BotGateway from "./BotGateway.ts";
import * as KevBinding from "./KevBinding.ts";

const SWEEP_EVERY = "15 minutes";

const trusphereGatewayEndpoint = (base: string, botId: BotId) =>
  `${base}/mcp/gateway/bots/${encodeURIComponent(botId)}`;
const provisionEndpoint = (base: string, botId: BotId) =>
  `${base}/api/v1/bots/${encodeURIComponent(botId)}/gateway/provision`;

/** `POST /api/v1/bots/:id/gateway/provision`, in TruSphere's `{ success, data }` envelope. */
const ProvisionReply = Schema.Struct({
  success: Schema.Literal(true),
  data: Schema.Struct({
    clientId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)),
    clientSecret: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1_000)),
    /** The owner TruSphere bound the client to; T3 Code turns act for this email. */
    ownerEmail: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(320))),
  }),
});
const decodeProvisionReply = Schema.decodeUnknownEffect(ProvisionReply);

const ProvisionBody = Schema.Struct({ name: Schema.String, kind: Schema.String });
const encodeProvisionBody = Schema.encodeEffect(Schema.fromJsonString(ProvisionBody));

export type EnrollOutcome =
  | "enrolled"
  | "already-enrolled"
  | "not-signed-in"
  | "custom-gateway"
  | "bot-off"
  | "failed";

export class TruSphereGateway extends Context.Service<
  TruSphereGateway,
  {
    /** Enrolls one bot if it should be and isn't; never fails, so a bot save never waits on it. */
    readonly enroll: (botId: BotId) => Effect.Effect<EnrollOutcome>;
    /** Enrolls every bot that should be, and drops enrollments for another TruSphere. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/bots/TruSphereGateway") {}

interface BotRow {
  readonly bot_id: string;
  readonly name: string;
  readonly kind: string;
  readonly enabled: number;
  readonly gateway_json: string | null;
  readonly enrolled_base: string | null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const binding = yield* KevBinding.KevBinding;
  const gateways = yield* BotGateway.BotGateway;
  const http = yield* HttpClient.HttpClient;

  const currentBase = settings.getSettings.pipe(
    Effect.map((current) => KevBinding.truSphereBase(current.teamRelayTruSphereUrl)),
    Effect.orElseSucceed(() => null),
  );

  const rowsFor = (botId: BotId | null) =>
    sql<BotRow>`
      SELECT bot.bot_id, bot.name, bot.kind, bot.enabled, bot.gateway_json,
        g.base_url AS enrolled_base
      FROM bot LEFT JOIN bot_trusphere_gateway g ON g.bot_id = bot.bot_id
      WHERE (${botId} IS NULL OR bot.bot_id = ${botId})
    `.pipe(NodeSqliteClient.readOnly);

  const provision = Effect.fnUntraced(function* (base: string, row: BotRow) {
    const botId = row.bot_id as BotId;
    const endpoint = provisionEndpoint(base, botId);
    const body = yield* encodeProvisionBody({ name: row.name, kind: row.kind as BotKind });
    const bytes = new TextEncoder().encode(body);
    const headers = yield* binding.authorize({ endpoint, body: bytes, bot: botId });
    if (Option.isNone(headers)) return "not-signed-in" as const;
    const response = yield* http.execute(
      HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeaders(headers.value),
        HttpClientRequest.bodyUint8Array(bytes, "application/json"),
      ),
    );
    const reply = yield* decodeProvisionReply(yield* response.json);
    // The secret is sealed before the endpoint is recorded, so no bot attaches a gateway it can't
    // sign in to.
    yield* gateways.saveClientSecret(botId, reply.data.clientSecret);
    yield* sql`
      INSERT INTO bot_trusphere_gateway
        (bot_id, base_url, client_id, mcp_url, token_url, owner_email, provisioned_at)
      VALUES (${botId}, ${base}, ${reply.data.clientId}, ${trusphereGatewayEndpoint(base, botId)},
        ${`${base}/oauth/token`}, ${reply.data.ownerEmail ?? null},
        ${DateTime.formatIso(yield* DateTime.now)})
      ON CONFLICT (bot_id) DO UPDATE SET base_url = excluded.base_url,
        client_id = excluded.client_id, mcp_url = excluded.mcp_url,
        token_url = excluded.token_url, owner_email = excluded.owner_email,
        provisioned_at = excluded.provisioned_at
    `;
    return "enrolled" as const;
  });

  const drop = (botId: string) =>
    sql`DELETE FROM bot_trusphere_gateway WHERE bot_id = ${botId}`.pipe(Effect.asVoid);

  const enrollRow = Effect.fnUntraced(function* (base: string | null, row: BotRow) {
    const botId = row.bot_id as BotId;
    // A custom gateway is the owner's Advanced override; it holds the bot's one gateway slot.
    if (row.gateway_json !== null) {
      if (row.enrolled_base !== null) yield* drop(row.bot_id);
      return "custom-gateway" as const;
    }
    if (base === null) {
      if (row.enrolled_base !== null) {
        yield* drop(row.bot_id);
        yield* gateways.removeClientSecret(botId);
      }
      return "not-signed-in" as const;
    }
    if (row.enabled !== 1) return "bot-off" as const;
    if (row.enrolled_base === base && (yield* gateways.hasClientSecret(botId))) {
      return "already-enrolled" as const;
    }
    return yield* provision(base, row);
  });

  const enroll: TruSphereGateway["Service"]["enroll"] = Effect.fn("TruSphereGateway.enroll")(
    function* (botId) {
      const row = (yield* rowsFor(botId))[0];
      if (row === undefined) return "failed" as const;
      return yield* enrollRow(yield* currentBase, row);
    },
    (effect, botId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("enrolling a bot in the TruSphere gateway failed", {
            botId,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      ),
  );

  const sweep: TruSphereGateway["Service"]["sweep"] = Effect.gen(function* () {
    const base = yield* currentBase;
    for (const row of yield* rowsFor(null)) {
      yield* enrollRow(base, row).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("enrolling a bot in the TruSphere gateway failed", {
            botId: row.bot_id,
            cause,
          }),
        ),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("the TruSphere gateway sweep failed", cause)),
    Effect.withSpan("TruSphereGateway.sweep"),
  );

  return TruSphereGateway.of({ enroll, sweep });
});

export const layer = Layer.effect(TruSphereGateway, make);

/** Enrolls bots at start and every 15 minutes, so a later sign-in or new bot needs no setup. */
export const layerSweeping = Layer.effectDiscard(
  Effect.gen(function* () {
    const gateway = yield* TruSphereGateway;
    yield* gateway.sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY)), Effect.forkScoped);
  }),
).pipe(Layer.provideMerge(layer));
