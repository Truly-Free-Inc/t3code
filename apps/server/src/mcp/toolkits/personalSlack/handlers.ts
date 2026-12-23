import {
  BOT_T3_CHANNEL,
  OrchestratorMcpFailure,
  TeamRelayIdentity,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BotThreads, T3_OWNER_ASKER } from "../../../bots/BotThreads.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { SignedHttpClient } from "../../../signedHttp/SignedHttpClient.ts";
import { TeamRelay } from "../../../teamRelay/TeamRelay.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PersonalSlackToolkit, Channels, Messages } from "./tools.ts";

const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Slack DMs require the signed-in owner's private, active personal bot chat.",
});
const unavailable = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Could not read personal Slack. Check the connection and try again.",
});

// Discovery checks the persisted chat without a relay round trip. Calls also verify the active turn.
export const privateOwnerBot = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  return yield* sql<{ readonly bot_id: string }>`
      SELECT b.bot_id FROM bot_conversation c JOIN bot b ON b.bot_id=c.bot_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id=c.thread_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.lineage.rootThreadId') = c.thread_id
      AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
      AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NULL
      AND json_extract(t.payload_json, '$.forkedFrom') IS NULL
      AND json_valid(t.payload_json) AND json_extract(t.payload_json,'$.guestShare') IS NULL
      AND c.thread_id=${threadId} AND b.kind='personal' AND b.enabled=1 AND b.owner='owner'
      AND c.channel=${BOT_T3_CHANNEL} AND c.conversation_key NOT LIKE 'routine:%' AND c.conversation_key!='behaviour:proactive'
      AND json_extract(c.asker_json,'$.channel')=${BOT_T3_CHANNEL}
      AND json_extract(c.asker_json,'$.id')=${T3_OWNER_ASKER.id}
      AND NOT EXISTS (SELECT 1 FROM team_relay_bot_share WHERE thread_id=c.thread_id)
      AND NOT EXISTS (SELECT 1 FROM team_relay_bot_thread WHERE thread_id=c.thread_id)
    `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.bot_id),
    Effect.orElseSucceed(() => undefined),
  );
});

const verify = Effect.gen(function* () {
  const scope = yield* McpInvocationContext;
  const caller = scope.thread;
  if (!scope.bots || !scope.capabilities.has("bot") || !caller || caller.subagent)
    return yield* denied;
  const { threadId } = caller;
  const relay = yield* TeamRelay;
  const identity = yield* relay
    .call("teamrelay.whoami", [])
    .pipe(
      Effect.timeout("2 seconds"),
      Effect.flatMap(Schema.decodeUnknownEffect(TeamRelayIdentity)),
    );
  if (!identity.personId.trim() || !identity.email.trim()) return yield* denied;
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId);
  if (
    !shell ||
    shell.providerInstanceId !== caller.providerInstanceId ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    shell.forkedFrom != null ||
    shell.lineage.rootThreadId !== threadId ||
    shell.lineage.parentThreadId !== null ||
    shell.lineage.relationshipToParent !== null ||
    !shell.activeRunId
  )
    return yield* denied;
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runIds: [shell.activeRunId],
  });
  const run = runs.find((r) => r.id === shell.activeRunId);
  if (
    !run ||
    (run.providerInstanceId !== undefined && run.providerInstanceId !== caller.providerInstanceId)
  )
    return yield* denied;
  const bots = yield* BotThreads;
  const asker = yield* bots.askerForMessage(threadId, run.userMessageId);
  if (
    asker.channel !== BOT_T3_CHANNEL ||
    asker.id !== T3_OWNER_ASKER.id ||
    asker.automated ||
    asker.guest ||
    asker.operator
  )
    return yield* denied;
  const botId = yield* privateOwnerBot(yield* SqlClient.SqlClient, threadId);
  if (!botId) return yield* denied;
  return {
    botId,
    personId: identity.personId,
    email: identity.email,
    runId: run.id,
    messageId: run.userMessageId,
  };
}).pipe(Effect.mapError(() => denied));

const recheck = Effect.fn("PersonalSlack.recheck")(function* (
  before: Effect.Success<typeof verify>,
) {
  const after = yield* verify;
  if (
    before.botId !== after.botId ||
    before.personId !== after.personId ||
    before.email !== after.email ||
    before.runId !== after.runId ||
    before.messageId !== after.messageId
  )
    return yield* denied;
});

const status = Effect.gen(function* () {
  const before = yield* verify;
  const relay = yield* TeamRelay;
  const result = yield* relay
    .personalSlack({ action: "status" })
    .pipe(Effect.mapError(() => unavailable));
  yield* recheck(before);
  if (!("connected" in result)) return yield* unavailable;
  return { before, connected: result.connected };
});

const dms = Effect.fn("PersonalSlack.read")(function* <A>(
  suffix: "" | "/history" | "/replies",
  schema: Schema.Decoder<A>,
  params: unknown,
) {
  const { before, connected } = yield* status;
  if (!connected)
    return { connected: false, message: "Connect personal Slack in The Hub first." } as const;
  const client = yield* SignedHttpClient;
  const result = yield* client
    .json(
      { method: "POST", path: "/api/v1/connectors/personal/slack/dms" + suffix, json: params },
      Schema.Struct({ success: Schema.Literal(true), data: schema }),
    )
    .pipe(Effect.mapError(() => unavailable));
  yield* recheck(before);
  return result.data;
});

export const layer = McpToolAccess.toLayer(PersonalSlackToolkit, {
  bot_slack_status: McpToolAccess.actsAsCaller(() =>
    status.pipe(Effect.map(({ connected }) => ({ connected }))),
  ),
  bot_slack_dms: McpToolAccess.actsAsCaller((params) => dms("", Channels, params)),
  bot_slack_dm_history: McpToolAccess.actsAsCaller((params) => dms("/history", Messages, params)),
  bot_slack_dm_replies: McpToolAccess.actsAsCaller((params) => dms("/replies", Messages, params)),
});
