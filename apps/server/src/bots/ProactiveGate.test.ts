import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  DEFAULT_BOT_BEHAVIOURS,
  type BotBehaviours,
  type ServerSettings,
} from "@t3tools/contracts";
import type { DeepPartial } from "@t3tools/shared/Struct";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Logger from "effect/Logger";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as BotBehaviourRunner from "./BotBehaviourRunner.ts";
import type { BotWakeInput } from "./BotService.ts";
import * as Kev from "./Kev.ts";
import * as ProactiveGate from "./ProactiveGate.ts";

const botId = BotId.make("bot:gated");
const START = Date.parse("2026-12-01T09:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const isoAt = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

const KevRequest = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.String,
    model: Schema.String,
    questions: Schema.Record(Schema.String, Schema.Unknown),
  }),
);
const decodeKevRequest = Schema.decodeUnknownSync(KevRequest);
const jsonText = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "bigint" ? String(inner) : inner,
  );

interface SentToKev {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly state: string;
  readonly model: string;
  readonly questions: ReadonlyArray<string>;
}

/** A Kev server in process: records each request and answers with `respond`. */
const fakeKev = (respond: () => Effect.Effect<Response>) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<Array<SentToKev>>([]);
    const http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
        const decoded = decodeKevRequest(new TextDecoder().decode(body));
        return Ref.update(sent, (all) => [
          ...all,
          {
            url: request.url,
            authorization: request.headers["authorization"],
            state: decoded.state,
            model: decoded.model,
            questions: Object.keys(decoded.questions),
          },
        ]).pipe(
          Effect.andThen(respond()),
          Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
        );
      }),
    );
    return { sent, http };
  });

const answers = (engage: number) =>
  Effect.succeed(
    Response.json({
      model: "kev-latest",
      answers: {
        engage: { type: "noul", noul: engage },
        urgency: { type: "score", score: 1.5, confidence: 0.4, legend: { "0": "can wait" } },
        driver: { type: "choice", choice: "messages", confidence: 0.6 },
      },
      usage: { input_tokens: 400, output_tokens: 3 },
    }),
  );

const KEV_ON: DeepPartial<ServerSettings> = {
  botsProactiveGate: "kev",
  kevUrl: "http://kev.test:8009/",
  kevApiKey: "kev-key",
  kevEngageThreshold: 0.5,
};

const gatedRunner = (http: Layer.Layer<HttpClient.HttpClient>, settings = KEV_ON) =>
  BotBehaviourRunner.layer.pipe(
    Layer.provide(
      ProactiveGate.layer.pipe(
        Layer.provide(Kev.layer.pipe(Layer.provide(http))),
        Layer.provide(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))),
        Layer.provide(ServerSettingsService.layerTest(settings)),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const seed = (behaviours: Partial<BotBehaviours>, lastProactiveAt: string | null = null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO bot (bot_id, name, kind, owner, instructions, rules_rev, model_selection_json,
        runtime_mode, project_id, workspace_strategy_json, tool_policy_json, wake_json, enabled,
        created_at, updated_at)
      VALUES (${botId}, 'Helper', 'team', 'owner', '', 1, '{}', 'approval-required', 'p',
        '{"type":"root"}', '{"mcpServers":[],"allow":[],"deny":[]}',
        '{"mentions":true,"directMessages":true,"routines":true}', 1,
        '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO bot_behaviour (bot_id, behaviours_json, last_proactive_at)
      VALUES (${botId}, ${JSON.stringify({ ...DEFAULT_BOT_BEHAVIOURS, ...behaviours })},
        ${lastProactiveAt})
    `;
  });

const PROACTIVE = { proactive: { enabled: true, intervalMinutes: 60, instruction: "Look." } };

/** Seeds a gated bot, sweeps once and returns its wakes and gate audit rows. */
const sweepOnce = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  yield* seed(PROACTIVE);
  const wakes = yield* Ref.make<Array<BotWakeInput>>([]);
  const runner = yield* BotBehaviourRunner.BotBehaviourRunner;
  yield* runner.sweep((input) => Ref.update(wakes, (all) => [...all, input]));
  return { wakes: yield* Ref.get(wakes), audit: yield* gateAudit };
});

const gateAudit = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly subject: string; readonly outcome: string; readonly ref: string }>`
    SELECT subject, outcome, ref FROM bot_audit WHERE bot_id = ${botId} AND kind = 'gate'
    ORDER BY audit_id
  `;
});

it.effect("skips the wake below the threshold and still counts the check", () =>
  Effect.gen(function* () {
    const kev = yield* fakeKev(() => answers(0.12));
    yield* Effect.gen(function* () {
      const { wakes, audit } = yield* sweepOnce;
      assert.lengthOf(wakes, 0);
      assert.lengthOf(audit, 1);
      assert.strictEqual(audit[0]?.subject, "gate:proactive");
      assert.strictEqual(
        audit[0]?.outcome,
        "skip reason=engage-below-threshold engage=0.12 threshold=0.50 urgency=1.50 driver=messages",
      );
      assert.strictEqual(audit[0]?.ref, `behaviour:proactive:${Math.floor(START / HOUR)}`);
      // Asked once per slot: the skipped check moved the interval on.
      const runner = yield* BotBehaviourRunner.BotBehaviourRunner;
      yield* TestClock.setTime(START + 10 * 60 * 1000);
      yield* runner.sweep(() => Effect.void);
      assert.lengthOf(yield* Ref.get(kev.sent), 1);
    }).pipe(Effect.provide(gatedRunner(kev.http)));

    const [request] = yield* Ref.get(kev.sent);
    assert.strictEqual(request?.url, "http://kev.test:8009/v1/systemone");
    assert.strictEqual(request?.authorization, "Bearer kev-key");
    assert.strictEqual(request?.model, "kev-latest");
    assert.deepStrictEqual(request?.questions, ["engage", "urgency", "driver"]);
  }),
);

it.effect("wakes at the threshold with a note of what Kev flagged", () =>
  Effect.gen(function* () {
    const kev = yield* fakeKev(() => answers(0.5));
    const { wakes, audit } = yield* sweepOnce.pipe(Effect.provide(gatedRunner(kev.http)));
    assert.lengthOf(wakes, 1);
    const text = wakes[0]?.text ?? "";
    const [note, rest] = [text.split("\n\n")[0], text.split("\n\n").slice(1).join("\n\n")];
    assert.strictEqual(
      note,
      "[Kev flagged this check: engage 0.50 (threshold 0.50), urgency 1.5 of 2; most likely: new messages from people that may need an answer or follow-up.]",
    );
    assert.isTrue(rest.startsWith("Look.\n\n[Built-in proactive check"));
    assert.strictEqual(wakes[0]?.wakeId, `behaviour:proactive:${Math.floor(START / HOUR)}`);
    assert.isTrue(audit[0]?.outcome.startsWith("wake reason=engage-at-or-above-threshold"));
  }),
);

it.effect("tells Kev what changed since the last check, not the bot's own runs", () =>
  Effect.gen(function* () {
    const kev = yield* fakeKev(() => answers(0.9));
    yield* Effect.gen(function* () {
      yield* TestClock.setTime(START);
      yield* seed(PROACTIVE, isoAt(START - 2 * HOUR));
      const sql = yield* SqlClient.SqlClient;
      const wakeRow = (at: number, asker: string, ref: string) => sql`
        INSERT INTO bot_audit (at, bot_id, asker, channel, kind, subject, outcome, ref)
        VALUES (${isoAt(at)}, ${botId}, ${asker}, ${asker.split(":")[0]!},
          'wake', 'thread:t1', 'ok', ${ref})
      `;
      yield* wakeRow(START - HOUR, "team-relay:alice", `bot-wake:${botId}:relay-1`);
      yield* wakeRow(START - HOUR, "t3:owner", `bot-wake:${botId}:behaviour:proactive:1`);
      yield* wakeRow(START - 30 * 60 * 1000, "t3:owner", `bot-wake:${botId}:owner-msg:x`);
      yield* wakeRow(START - 3 * HOUR, "t3:owner", `bot-wake:${botId}:from-owner`);
      const runner = yield* BotBehaviourRunner.BotBehaviourRunner;
      yield* runner.sweep(() => Effect.void);
    }).pipe(Effect.provide(gatedRunner(kev.http)));
    const state = (yield* Ref.get(kev.sent))[0]?.state ?? "";
    assert.include(state, "New messages since the last check (1, newest first):");
    assert.include(state, "from team-relay:alice");
    assert.include(
      state,
      "The owner last wrote to the bot: 2026-12-01T06:00:00.000Z (3 hours ago)",
    );
    assert.notInclude(state, "owner-msg");
  }),
);

it.effect("fails open, and audits why, when Kev answers garbage or is down", () =>
  Effect.gen(function* () {
    const logs: Array<string> = [];
    const captureLogs = Logger.layer(
      [Logger.make((entry) => void logs.push(jsonText(entry.message)))],
      {
        mergeWithExisting: false,
      },
    );
    const down = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: "ECONNREFUSED" }),
          }),
        ),
      ),
    );
    for (const [respond, reason] of [
      [() => new Response("<html>bad gateway</html>"), "kev-decode"],
      [() => Response.json({ answers: { engage: { type: "noul", noul: 1.7 } } }), "kev-decode"],
      [() => new Response("busy", { status: 503 }), "kev-status"],
      [undefined, "kev-unreachable"],
    ] as const) {
      const kev = yield* fakeKev(() => Effect.sync(() => respond!()));
      const { wakes, audit } = yield* sweepOnce.pipe(
        Effect.provide(
          Layer.merge(gatedRunner(respond === undefined ? down : kev.http), captureLogs),
        ),
      );
      assert.lengthOf(wakes, 1, reason);
      assert.notInclude(wakes[0]?.text ?? "", "Kev flagged");
      assert.strictEqual(audit[0]?.outcome, `wake reason=${reason} threshold=0.50`);
    }
    // The request carried the key and the bot's state; neither reaches the logs.
    assert.include(logs.join("\n"), "kev-unreachable");
    assert.notInclude(logs.join("\n"), "kev-key");
    assert.notInclude(logs.join("\n"), "Its proactive job");
  }),
);

it.effect("keeps one audit row per slot while a gated wake keeps failing", () =>
  Effect.gen(function* () {
    const kev = yield* fakeKev(() => answers(0.9));
    yield* Effect.gen(function* () {
      yield* TestClock.setTime(START);
      yield* seed(PROACTIVE);
      const runner = yield* BotBehaviourRunner.BotBehaviourRunner;
      yield* runner.sweep(() => Effect.fail("down"));
      yield* TestClock.setTime(START + 5 * 60 * 1000);
      yield* runner.sweep(() => Effect.fail("down"));
      const audit = yield* gateAudit;
      assert.lengthOf(audit, 1);
      assert.strictEqual(audit[0]?.ref, `behaviour:proactive:${Math.floor(START / HOUR)}`);
    }).pipe(Effect.provide(gatedRunner(kev.http)));
    assert.lengthOf(yield* Ref.get(kev.sent), 2);
  }),
);

it.effect("fails open when Kev is too slow", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const kev = yield* fakeKev(() =>
      Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const { wakes, audit } = yield* Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(sweepOnce);
      yield* Deferred.await(asked);
      yield* TestClock.adjust("11 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(gatedRunner(kev.http)));
    assert.lengthOf(wakes, 1);
    assert.strictEqual(audit[0]?.outcome, "wake reason=kev-timeout threshold=0.50");
  }),
);

it.effect("asks nothing and audits nothing while the gate is off", () =>
  Effect.gen(function* () {
    const kev = yield* fakeKev(() => answers(0));
    const { wakes, audit } = yield* sweepOnce.pipe(
      Effect.provide(gatedRunner(kev.http, { ...KEV_ON, botsProactiveGate: "off" })),
    );
    assert.lengthOf(wakes, 1);
    assert.isTrue(wakes[0]?.text.startsWith("Look."));
    assert.lengthOf(audit, 0);
    assert.lengthOf(yield* Ref.get(kev.sent), 0);
  }),
);

it.effect("wakes without asking while no Kev can be reached, as on a fresh install", () =>
  Effect.gen(function* () {
    for (const [settings, reason] of [
      [{}, "kev-unset"],
      [{ teamRelayTruSphereUrl: "https://trusphere.test" }, "trusphere-auth-unavailable"],
    ] as const) {
      const kev = yield* fakeKev(() => answers(0));
      const { wakes, audit } = yield* sweepOnce.pipe(
        Effect.provide(gatedRunner(kev.http, settings)),
      );
      assert.lengthOf(wakes, 1, reason);
      assert.strictEqual(audit[0]?.outcome, `wake reason=${reason} threshold=0.50`);
      assert.lengthOf(yield* Ref.get(kev.sent), 0);
    }
  }),
);
