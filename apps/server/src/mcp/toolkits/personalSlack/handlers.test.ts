import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ThreadId,
  MessageId,
  ProviderInstanceId,
  type BotAsker,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BotThreads, T3_OWNER_ASKER, AUTOMATED_OWNER_ASKER } from "../../../bots/BotThreads.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import { SignedHttpClient } from "../../../signedHttp/SignedHttpClient.ts";
import { TeamRelay } from "../../../teamRelay/TeamRelay.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { HandlersLayer } from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import { layer } from "./handlers.ts";
import { PersonalSlackToolkit } from "./tools.ts";

it("advertises object inputs for every Slack tool, including status without arguments", () => {
  for (const tool of Object.values(PersonalSlackToolkit.tools)) {
    expect(advertisedJsonSchema(tool).type).toBe("object");
  }
});

const stub = <Service>(methods: Partial<Service>) => methods as Service;

it.effect("only releases normalized Slack results to the same active private owner turn", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:private");
    const providerInstanceId = ProviderInstanceId.make("codex");
    let shell = liveThreadShell(threadId);
    yield* sql`INSERT INTO bot (bot_id,name,kind,owner,instructions,rules_rev,model_selection_json,runtime_mode,project_id,workspace_strategy_json,tool_policy_json,wake_json,enabled,created_at,updated_at)
 VALUES ('b','Bot','personal','owner','',1,'{}','full-access','p','{}','{}','{}',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`;
    yield* sql`INSERT INTO bot_conversation VALUES ('b','t3','main',${threadId},'{"channel":"t3","id":"owner"}',CURRENT_TIMESTAMP)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
 VALUES (${threadId},'p','Chat','codex','full-access','default',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,${JSON.stringify({ lineage: shell.lineage })})`;
    let asker: BotAsker = T3_OWNER_ASKER;
    let personId = "owner";
    let connected = false;
    let helper = false;
    let duringRead: Effect.Effect<void> = Effect.void;
    const reads: Array<unknown> = [];
    const channelId = "D12345678";
    const call = Effect.fn("test.call")(
      function* (
        name: keyof typeof PersonalSlackToolkit.tools,
        input: Record<string, unknown> = {},
      ) {
        const kit = yield* PersonalSlackToolkit;
        const parts = yield* kit
          .handle(name, input as never)
          .pipe(Stream.unwrap, Stream.runCollect);
        return parts.at(-1)!;
      },
      (effect) =>
        effect.pipe(
          Effect.provide(
            HandlersLayer.layer(layer).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  Layer.succeed(McpInvocationContext, {
                    environmentId: EnvironmentId.make("env"),
                    requestNamespace: "test",
                    thread: {
                      threadId,
                      providerInstanceId,
                      providerSessionId: "test",
                      subagent: helper,
                    },
                    client: undefined,
                    capabilities: new Set(["bot", "orchestration"] as const),
                    bots: true,
                    issuedAt: 0,
                  }),
                  Layer.succeed(
                    BotThreads,
                    stub<BotThreads["Service"]>({
                      askerForMessage: () => Effect.succeed(asker),
                    }),
                  ),
                  Layer.succeed(
                    ThreadManagementService,
                    stub<ThreadManagementService["Service"]>({
                      getThreadShell: () => Effect.succeed(shell),
                      getThreadRecords: () =>
                        Effect.succeed({
                          runs: [
                            {
                              id: shell.activeRunId,
                              userMessageId: MessageId.make("msg"),
                              providerInstanceId,
                            },
                          ],
                        } as never),
                    }),
                  ),
                  Layer.succeed(
                    TeamRelay,
                    stub<TeamRelay["Service"]>({
                      call: () =>
                        Effect.succeed({
                          personId,
                          email: "owner@example.test",
                          displayName: "Owner",
                          orgRole: "member",
                        }),
                      personalSlack: () =>
                        Effect.succeed({ connected, slackUserId: null, slackTeamId: null }),
                    }),
                  ),
                  Layer.succeed(
                    SignedHttpClient,
                    stub<SignedHttpClient["Service"]>({
                      json: (request, schema) =>
                        Effect.gen(function* () {
                          reads.push([request.method, request.path, request.json]);
                          yield* duringRead;
                          const data = request.path.endsWith("/dms")
                            ? { channels: [], nextCursor: null, secret: "hidden" }
                            : {
                                channelId,
                                peerSlackUserId: "U12345678",
                                messages: [],
                                hasMore: false,
                                nextCursor: null,
                              };
                          return yield* Schema.decodeEffect(schema)({
                            success: true,
                            data,
                          }).pipe(Effect.orDie);
                        }),
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
    );
    expect((yield* call("bot_slack_status")).result).toEqual({ connected: false });
    expect((yield* call("bot_slack_dms")).result).toMatchObject({ connected: false });
    connected = true;
    helper = true;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    helper = false;
    shell = liveThreadShell(threadId, { activeRunId: null });
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    shell = liveThreadShell(threadId);
    asker = AUTOMATED_OWNER_ASKER;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    asker = T3_OWNER_ASKER;
    yield* sql`UPDATE bot SET enabled=0`;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    yield* sql`UPDATE bot SET enabled=1,kind='team'`;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    yield* sql`UPDATE bot SET kind='personal'`;
    yield* sql`UPDATE bot_conversation SET channel='team-relay'`;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    yield* sql`UPDATE bot_conversation SET channel='t3'`;
    yield* sql`UPDATE bot_conversation SET conversation_key='routine:daily'`;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    yield* sql`UPDATE bot_conversation SET conversation_key='main'`;
    yield* sql`INSERT INTO team_relay_bot_share VALUES (${threadId},'other')`;
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    yield* sql`DELETE FROM team_relay_bot_share`;
    expect(reads).toEqual([]);
    expect((yield* call("bot_slack_dms", { limit: 3 })).result).toEqual({
      channels: [],
      nextCursor: null,
    });
    expect((yield* call("bot_slack_dm_history", { channelId })).isFailure).toBe(false);
    const replies = { channelId, threadTs: "123.456" };
    expect((yield* call("bot_slack_dm_replies", replies)).isFailure).toBe(false);
    expect(reads).toEqual([
      ["POST", "/api/v1/connectors/personal/slack/dms", { limit: 3 }],
      ["POST", "/api/v1/connectors/personal/slack/dms/history", { channelId }],
      ["POST", "/api/v1/connectors/personal/slack/dms/replies", replies],
    ]);
    duringRead = Effect.sync(() => {
      shell = liveThreadShell(threadId, { activeRunId: null });
    });
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    shell = liveThreadShell(threadId);
    duringRead = Effect.sync(() => {
      personId = "switched";
    });
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    duringRead =
      sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.guestShare',json('{"id":"guest"}'))`.pipe(
        Effect.orDie,
        Effect.asVoid,
      );
    expect((yield* call("bot_slack_dms")).isFailure).toBe(true);
    expect(reads).toHaveLength(6);
  }).pipe(Effect.provide(Sqlite.layerMemory.pipe(Layer.provide(NodeCrypto.layerDigest)))),
);
