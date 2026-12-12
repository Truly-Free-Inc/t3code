/**
 * TruSphere's MCP gateway with no setup (TSP-435): while bound through Kev, this server gets one
 * personal gateway client from `POST /api/v1/mcp-gateway/provision`, used by every bot without a
 * custom gateway. A personal client acts for its owner only; other askers' turns run without it.
 */
import * as NodeOS from "node:os";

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

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamRelay from "../teamRelay/TeamRelay.ts";
import { TRUSPHERE_GATEWAY_SECRET } from "./BotGateway.ts";
import * as KevBinding from "./KevBinding.ts";

const SWEEP_EVERY = "15 minutes";
const PROVISION_PATH = "/api/v1/mcp-gateway/provision";

/** TruSphere's base URL rule: https, or http on this machine for development. */
const TruSphereUrl = Schema.String.check(
  Schema.isMaxLength(500),
  Schema.makeFilter((value) => KevBinding.truSphereBase(value) !== null),
);

const ProvisionReply = Schema.Struct({
  success: Schema.Literal(true),
  data: Schema.Struct({
    botId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
    clientId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
    clientSecret: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256)),
    tokenUrl: TruSphereUrl,
    gatewayUrl: TruSphereUrl,
    subjectTokenType: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)),
  }),
});
const decodeProvisionReply = Schema.decodeUnknownEffect(ProvisionReply);

const ProvisionBody = Schema.Struct({ deviceLabel: Schema.String });
const encodeProvisionBody = Schema.encodeEffect(Schema.fromJsonString(ProvisionBody));

export class TruSphereGateway extends Context.Service<
  TruSphereGateway,
  {
    /** Provisions this server's client if a bot would use it and none is held; never fails. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/bots/TruSphereGateway") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const binding = yield* KevBinding.KevBinding;
  const relay = yield* TeamRelay.TeamRelay;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const http = yield* HttpClient.HttpClient;

  const currentBase = settings.getSettings.pipe(
    Effect.map((current) => KevBinding.truSphereBase(current.teamRelayTruSphereUrl)),
    Effect.orElseSucceed(() => null),
  );

  const drop = Effect.gen(function* () {
    yield* sql`DELETE FROM trusphere_gateway_client`;
    yield* secrets.remove(TRUSPHERE_GATEWAY_SECRET);
  });

  const provision = Effect.fnUntraced(function* (base: string) {
    const endpoint = `${base}${PROVISION_PATH}`;
    const body = new TextEncoder().encode(
      yield* encodeProvisionBody({ deviceLabel: NodeOS.hostname().trim().slice(0, 64) }),
    );
    const headers = yield* binding.authorize({ endpoint, body, bot: "trucode-gateway" });
    if (Option.isNone(headers)) return;
    const response = yield* http.execute(
      HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeaders(headers.value),
        HttpClientRequest.bodyUint8Array(body, "application/json"),
      ),
    );
    const reply = (yield* decodeProvisionReply(yield* response.json)).data;
    const ownerEmail = yield* relay.status.pipe(
      Effect.map((status) => status.identity?.email ?? null),
      Effect.orElseSucceed(() => null),
    );
    // The secret is sealed before the client is recorded, so no bot attaches one it can't use.
    yield* secrets.set(TRUSPHERE_GATEWAY_SECRET, new TextEncoder().encode(reply.clientSecret));
    yield* sql`DELETE FROM trusphere_gateway_client`;
    yield* sql`
      INSERT INTO trusphere_gateway_client (id, base_url, trusphere_bot_id, client_id, mcp_url,
        token_url, subject_token_type, owner_email, provisioned_at)
      VALUES (1, ${base}, ${reply.botId}, ${reply.clientId}, ${reply.gatewayUrl}, ${reply.tokenUrl},
        ${reply.subjectTokenType}, ${ownerEmail}, ${DateTime.formatIso(yield* DateTime.now)})
    `;
  });

  const sweep: TruSphereGateway["Service"]["sweep"] = Effect.gen(function* () {
    const base = yield* currentBase;
    if (base === null) return yield* drop;
    const held = yield* sql<{ readonly base_url: string }>`
      SELECT base_url FROM trusphere_gateway_client
    `.pipe(NodeSqliteClient.readOnly);
    if (held[0]?.base_url === base && Option.isSome(yield* secrets.get(TRUSPHERE_GATEWAY_SECRET))) {
      return;
    }
    const wanted = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM bot WHERE enabled = 1 AND gateway_json IS NULL
    `.pipe(NodeSqliteClient.readOnly);
    if ((wanted[0]?.n ?? 0) === 0) return;
    yield* provision(base);
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("the TruSphere gateway sweep failed", cause)),
    Effect.withSpan("TruSphereGateway.sweep"),
  );

  return TruSphereGateway.of({ sweep });
});

export const layer = Layer.effect(TruSphereGateway, make);

/** Provisions at start and every 15 minutes, so a later sign-in or new bot needs no setup. */
export const layerSweeping = Layer.effectDiscard(
  Effect.gen(function* () {
    const gateway = yield* TruSphereGateway;
    yield* gateway.sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY)), Effect.forkScoped);
  }),
).pipe(Layer.provideMerge(layer));
