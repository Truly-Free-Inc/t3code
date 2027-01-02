import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TandemBoard, TandemSelfObservation } from "@t3tools/contracts/tandemSession";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import * as TandemTelemetry from "../telemetry/TandemTelemetry.ts";
import * as Observation from "./TandemSelfObservation.ts";
import { TandemSession } from "./TandemSession.ts";

const NOW = Date.parse("2027-01-01T18:00:00.000Z");
/** Said, answered, typed or shown. It may be nowhere in a diagnosis. */
const SECRET = "synthetic-secret-token";
const PEACH_BOWL = ThreadId.make("thread:1f3dbb0449be");
const ASKING = ThreadId.make("thread:7305bac59938");
const encode = Schema.encodeEffect(TandemSelfObservation);
const iso = (beforeNow: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - beforeNow));

const bubble = Effect.fnUntraced(function* (
  threadId: string,
  title: string,
  kind: "bubble" | "thread",
  runs: ReadonlyArray<readonly [from: number, to: number | null, status: string]>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at,
        updated_at, payload_json)
    VALUES (${threadId}, 'scratch', ${title}, 'codex', 'full-access', 'default', ${iso(9e6)},
      ${iso(0)}, ${JSON.stringify({ kind, title })})
  `;
  for (const [index, [from, to, status]] of runs.entries()) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
      VALUES (${`${threadId}:${index}`}, ${threadId}, ${index}, 'codex', ${status}, ${iso(from)},
        ${to === null ? null : iso(to)}, ${JSON.stringify({ prompt: SECRET, modelSelection: { instanceId: "codex", model: "gpt-6.1-terra" } })})
    `;
  }
});

let items = 0;
const item = Effect.fnUntraced(function* (
  threadId: string,
  type: string,
  [from, to, status]: readonly [from: number, to: number | null, status: string],
  payload: object,
) {
  const sql = yield* SqlClient.SqlClient;
  const ordinal = ++items;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
    VALUES (${`item:${ordinal}`}, ${threadId}, ${`${threadId}:0`}, ${ordinal}, ${type}, ${status},
      ${iso(0)}, ${JSON.stringify({
        startedAt: iso(from),
        completedAt: to === null ? null : iso(to),
        ...payload,
      })})
  `;
});

const board: TandemBoard = {
  revision: 4,
  path: "call",
  listening: "listening",
  queue: [],
  driving: null,
  bubbles: [
    {
      id: "b2",
      goal: "Explain why the click took so long",
      status: "Checking",
      state: "preparing",
      threadId: ASKING,
      findings: [SECRET],
      approval: { id: "a1", bubbleId: "b2", version: 1, action: "send", what: SECRET, to: SECRET },
      startedAt: iso(3_000),
    },
  ],
};

const session = {
  board: Effect.succeed(board),
  vitals: Effect.succeed({
    callId: "call-9",
    standbyReady: true,
    cards: [{ id: "answer:b1", kind: "answer", bubbleId: "b1" }],
    launches: [
      {
        bubbleId: "b1",
        threadId: PEACH_BOWL,
        at: NOW - 20_000,
        cost: {
          source: "call",
          at: NOW - 20_000,
          ms: 350,
          sinceSpeechMs: 900,
          timing: { deMs: 40, writerMs: 290, fastPath: false, source: "writer" },
        },
        launchMs: 400,
        standbyHit: true,
        captureMs: 180,
        display: 2,
        ttsFirstSoundMs: 240,
      },
    ],
  }),
} as unknown as TandemSession["Service"];

const layer = it.layer(
  Layer.mergeAll(
    NodeSqliteClient.layer({ filename: ":memory:" }),
    Layer.succeed(TandemSession, session),
    TandemTelemetry.layerTest([]),
  ),
);

layer("TandemSelfObservation", (it) => {
  it.effect("accounts for the latest bubbles without being told what to look for", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* runMigrations();
      yield* bubble(PEACH_BOWL, "Click on the Peach Bowl to explore the game details", "bubble", [
        [19_650, 10_600, "completed"],
      ]);
      yield* bubble(ASKING, "Explain why the click took so long", "bubble", [
        [2_500, null, "running"],
      ]);
      yield* bubble("thread:hour-old", "Find the BYU score", "bubble", [
        [3_600_000, 3_590_000, "completed"],
      ]);
      yield* bubble("thread:spare", "Tandem bubble", "bubble", []);
      yield* bubble("thread:work", "Refactor the store", "thread", [[5_000, null, "running"]]);
      yield* item(PEACH_BOWL, "user_message", [19_650, 19_650, "completed"], { text: SECRET });
      yield* item(PEACH_BOWL, "dynamic_tool", [18_600, 16_600, "completed"], {
        toolName: "mcp__t3-code__desktop_observe",
        input: { display: 1 },
        output: SECRET,
      });
      yield* item(PEACH_BOWL, "dynamic_tool", [14_600, 13_600, "failed"], {
        toolName: "mcp__t3-code__desktop_act",
        input: { display: 0, commands: `type "${SECRET}"` },
        output: JSON.stringify({ code: "capability_denied", message: SECRET }),
      });
      yield* item(PEACH_BOWL, "dynamic_tool", [13_600, 13_100, "failed"], {
        toolName: "mcp__notes__find",
        input: {},
        output: JSON.stringify({ code: "Alexander", message: SECRET }),
      });
      // Side by side, which is one wait.
      yield* item(PEACH_BOWL, "web_search", [12_600, 11_600, "completed"], { patterns: [SECRET] });
      yield* item(PEACH_BOWL, "command_execution", [12_100, 11_600, "failed"], {
        input: SECRET,
        output: SECRET,
        exitCode: 2,
      });
      yield* item(ASKING, "dynamic_tool", [1_500, null, "running"], {
        toolName: "mcp__t3-code__tandem_self_diagnose",
        input: {},
      });

      const telemetry = yield* TandemTelemetry.TandemTelemetry;
      yield* telemetry.record("tandem.microphone", {
        inputKind: "built-in",
        outputKind: "bluetooth",
        cancelsEcho: true,
        bargeInEnabled: true,
        droppedBuffers: 3,
        echoFallbackReason: "none",
      });
      for (const [ms, clusterDeMs] of [
        [350, 40],
        [150, 20],
        [900, 60],
      ]) {
        yield* telemetry.record("tandem.decision", {
          source: "call",
          outcome: "decided",
          ms,
          sinceSpeechMs: ms! + 100,
          clusterDeMs,
          clusterWriterMs: 290,
          clusterSource: "writer",
        });
      }
      yield* telemetry.record("tandem.bubble.ended", {
        bubble: "b1",
        outcome: "done",
        durationMs: 9_400,
      });
      yield* telemetry.record("tandem.call.ended", { reason: "dropped", live: true });
      yield* telemetry.record("tandem.playback", { outcome: "cut", reason: "barge-in" });
      yield* telemetry.record("tandem.playback", { outcome: "resumed", reason: "noise-resumed" });
      yield* telemetry.record("tandem.reply", { engine: "orpheus", outcome: "failed" });
      yield* telemetry.record("tandem.reply", { outcome: "spoken", firstSoundMs: 240 });

      const seen = yield* Observation.observe({}, Effect.succeed("orpheus"));
      // What the tool's schema lets through is all there is.
      const everything = JSON.stringify(yield* encode(seen, { onExcessProperty: "error" }));
      assert.notInclude(everything, SECRET);
      assert.notInclude(everything, "Alexander");

      assert.deepStrictEqual(seen.liveState, {
        sessionActive: true,
        path: "call",
        listening: "listening",
        voiceEngine: "orpheus",
        mic: {
          inputKind: "built-in",
          outputKind: "bluetooth",
          cancelsEcho: true,
          bargeInEnabled: true,
          droppedBuffers: 3,
          echoFallbackReason: "none",
        },
        activeCallId: "call-9",
        standbyReady: true,
        board: [
          {
            bubbleId: "b2",
            threadId: ASKING,
            goal: "Explain why the click took so long",
            state: "preparing",
            status: "Checking",
            hasPendingApproval: true,
          },
        ],
        visibleCards: [{ id: "answer:b1", kind: "answer", bubbleId: "b1" }],
      });

      assert.deepStrictEqual(
        seen.recentBubbles.map(({ threadId }) => threadId),
        [ASKING, PEACH_BOWL],
      );
      const [asking, click] = seen.recentBubbles;
      assert.deepInclude(asking, { bubbleId: "b2", outcome: null, totalMs: 2_500 });
      assert.deepInclude(asking?.toolCalls[0], { status: "running", durationMs: 1_500 });
      const { toolCalls, ...timing } = click!;
      assert.deepStrictEqual(timing, {
        bubbleId: "b1",
        threadId: PEACH_BOWL,
        title: "Click on the Peach Bowl to explore the game details",
        state: "gone",
        outcome: "done",
        provider: "codex",
        model: "gpt-6.1-terra",
        createdAt: iso(20_000),
        updatedAt: iso(10_600),
        totalMs: 10_300,
        speechToDecisionMs: 900,
        decisionMs: 350,
        decisionSource: "call",
        timing: { deMs: 40, writerMs: 290, fastPath: false, source: "writer" },
        launchMs: 400,
        turn0CaptureMs: 180,
        standbyHit: true,
        turn0FrameAttached: true,
        turn0Display: 2,
        firstStepMs: 2_300,
        firstToolMs: 1_050,
        ttsFirstSoundMs: 240,
        toolTotalMs: 4_500,
        modelMs: 4_500,
        toolCallCount: 5,
      });
      assert.strictEqual(
        timing.totalMs,
        timing.speechToDecisionMs! + timing.launchMs! + timing.toolTotalMs + timing.modelMs,
      );
      assert.deepStrictEqual(
        toolCalls.map(({ startedAt: _, ...call }) => call),
        [
          { tool: "desktop_observe", status: "completed", durationMs: 2_000, display: 1 },
          {
            tool: "desktop_act",
            status: "failed",
            durationMs: 1_000,
            display: 0,
            error: "capability_denied",
          },
          { tool: "mcp__notes__find", status: "failed", durationMs: 500, error: "failed" },
          { tool: "web_search", status: "completed", durationMs: 1_000 },
          { tool: "command_execution", status: "failed", durationMs: 500, error: "exit_2" },
        ],
      );

      assert.deepStrictEqual(seen.timingSummary, {
        decisionMs: { count: 3, p50: 350, p95: 900 },
        sinceSpeechMs: { count: 3, p50: 450, p95: 1_000 },
        launchMs: { count: 1, p50: 400, p95: 400 },
        firstStepMs: { count: 2, p50: 1_000, p95: 2_300 },
        bubbleDurationMs: { count: 1, p50: 9_400, p95: 9_400 },
        ttsFirstSoundMs: { count: 1, p50: 240, p95: 240 },
        clusterDeMs: { count: 3, p50: 40, p95: 60 },
        clusterWriterMs: { count: 3, p50: 290, p95: 290 },
        callDrops: 1,
        bargeInCuts: 1,
        noiseResumed: 1,
        ttsFailures: 1,
        standbyHits: 1,
        turn0Attached: 1,
      });
      assert.deepInclude(seen.recentTimeline[1], {
        event: "tandem.decision",
        clusterDeMs: 40,
        clusterWriterMs: 290,
        clusterSource: "writer",
      });
      assert.strictEqual(seen.recentTimeline.at(-1)?.["firstSoundMs"], 240);

      for (let count = 0; count < 70; count++) yield* telemetry.record("tandem.stop", {});
      const wider = yield* Observation.observe(
        { limit: 3, windowMinutes: 90 },
        Effect.succeed(null),
      );
      assert.strictEqual(wider.recentBubbles.at(-1)?.title, "Find the BYU score");
      assert.lengthOf(wider.recentTimeline, 60);
      const one = yield* Observation.observe({ limit: 1 }, Effect.succeed(null));
      assert.deepStrictEqual(
        one.recentBubbles.map(({ bubbleId }) => bubbleId),
        ["b2"],
      );
    }),
  );
});
