import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { makeLocalFileTracer } from "@t3tools/shared/observability";
import * as Tracer from "effect/Tracer";
import * as Effect from "effect/Effect";
import { makeSession, said } from "./TandemSession.testkit.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as Repair from "./TandemSelfRepair.ts";
import { describe, expect, it } from "@effect/vitest";
import * as TandemTelemetry from "../telemetry/TandemTelemetry.ts";
import * as TandemSurface from "./TandemSurface.ts";
import * as Health from "./TandemSelfHealth.ts";

const now = 1_800_000_000_000;
const marker = "synthetic-secret-token";
const span = (name: string, attributes: Record<string, unknown>, age = 0) =>
  JSON.stringify({
    type: "effect-span",
    name,
    startTimeUnixNano: `${now - age}000000`,
    attributes: { ...attributes, transcript: marker, authorization: marker },
    events: [{ name: marker }],
    exit: { cause: marker },
  });
const series = (count: number, make: (age: number) => string) =>
  Array.from({ length: count }, (_, i) => make(i * 5000));
const decision = (ignoreOnly: boolean, age: number) =>
  span("TandemSession.decide", { ignoreOnly }, age);
const mic = (droppedBuffers: number, age: number) =>
  span("Tandem.microphone", { droppedBuffers }, age);

describe("Tandem self health", () => {
  it("waits for delegated review and follows the final result across a restart", () => {
    const completed = { status: "completed" as const };
    const reviewed = { ...completed, output: { value: { result: "reviewed" } } };
    expect(Repair.settledOutcome({ timedOut: true, run: completed })).toBe("running");
    expect(Repair.settledOutcome({ timedOut: false, run: completed })).toBe("failed");
    expect(Repair.settledOutcome({ timedOut: false, run: reviewed, resultRun: completed })).toBe(
      "reviewed",
    );
    expect(
      Repair.settledOutcome({ timedOut: false, run: reviewed, resultRun: { status: "failed" } }),
    ).toBe("failed");
    expect(
      Repair.settledOutcome({ timedOut: false, run: { status: "cancelled" }, resultRun: reviewed }),
    ).toBe("reviewed");
    expect(
      Repair.settledOutcome({
        timedOut: false,
        run: reviewed,
        resultRun: { status: "rolled_back" },
      }),
    ).toBe("rolled_back");
  });
  it("projects only closed signatures and counts, even with hostile attributes, ids and errors", () => {
    const traces = [
      ...series(3, (age) => span("Tandem.helperEnded", { how: "exited" }, age)),
      ...series(3, (age) => span("Tandem.microphone", { rebuilt: true }, age)),
      ...series(3, (age) => mic(12, age)),
      ...series(3, (age) => span("TandemCall.leave", { dropped: true }, age)),
      ...series(6, (age) => decision(true, age)),
      ...series(3, (age) => span("TandemSession.decide", { repeatedReply: true }, age + 40000)),
      span("TandemSession.decide", { duplicateLaunch: true }, 60000),
      span(marker, { how: "exited" }),
      marker,
      "null",
      "{",
    ];
    const report = Health.analyze(now, traces, [
      JSON.stringify({
        at: "2027-01-15T08:00:00.000Z",
        bubbleId: marker,
        threadId: marker,
        outcome: { kind: "popped", why: marker },
      }),
    ]);
    expect(report).toEqual({
      anomalies: [
        "helper-crash",
        "helper-loop",
        "microphone-rebuild",
        "dropped-buffers",
        "duplicate-launch",
        "repeat-reply",
        "ignore-only",
        "call-drop",
      ],
      bubbleExits: 1,
    });
    expect(JSON.stringify(report)).not.toContain(marker);
  });
  it("does not connect stale, interrupted or isolated events into a loop", () => {
    expect(
      Health.analyze(
        now,
        [
          span("Tandem.helperEnded", { how: "exited" }, 901000),
          span("Tandem.helperEnded", { how: "lost" }),
          span("TandemCall.leave", { dropped: "true" }),
          ...series(3, (age) => span("TandemCall.leave", { dropped: false }, age)),
          ...series(7, (age) => decision(age !== 15000, age)),
          mic(1, 0),
          mic(0, 5000),
          mic(1, 10000),
          mic(1, 40000),
        ],
        [marker],
      ).anomalies,
    ).toEqual([]);
  });
  it("correlates actual launches by utterance within three seconds only", () => {
    const burst = Health.launchTracker();
    expect(burst("one", 0)).toBe(false);
    expect(burst("two", 1)).toBe(false);
    expect(burst("one", 3000)).toBe(true);
    expect(burst("one", 6001)).toBe(false);
    expect(burst(undefined, 6002)).toBe(false);
    const word = { callId: "call", startMs: 100, endMs: 200 };
    expect(burst("three", 7000, [word])).toBe(false);
    expect(burst("four", 7100, [{ ...word, startMs: 110 }])).toBe(true);
    expect(burst("five", 7200, [{ ...word, callId: "elsewhere" }])).toBe(false);
  });
  it("keeps the hour limit across retries and halts on the second failure or rollback", () => {
    const failed = Health.finish({ lastAttempt: now, failures: 0 }, "failed");
    expect(Health.breaker(failed, now + 3599999)).toBe("cooldown");
    expect(Health.breaker(failed, now + 3600000)).toBe("ready");
    expect(Health.breaker(Health.finish(failed, "rolled_back"), now + 86400000)).toBe("halted");
    expect(Health.finish(failed, "reviewed").failures).toBe(1);
  });
});

it.effect(
  "reserves across calls, sends only the projection and alerts once after a rollback and launch failure",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverTracePath, stateDir } = yield* ServerConfig.ServerConfig;
      yield* TestClock.setTime(now);
      const trace = span("Tandem.helperEnded", { how: "exited" });
      yield* fs.writeFileString(serverTracePath, trace);
      const requests: string[] = [];
      let alerts = 0;
      let active = true;
      const check = (repair: boolean) =>
        Repair.run(
          repair,
          Effect.succeed({ projectId: ProjectId.make("project:test"), model: "gpt-5.4" }),
          (input) => {
            requests.push(JSON.stringify(input));
            return requests.length > 1
              ? Effect.fail(marker)
              : Effect.succeed({
                  projectId: ProjectId.make("project:test"),
                  threadId: ThreadId.make("thread:test"),
                  runId: RunId.make("run:test"),
                });
          },
          () => Effect.succeed(active ? ("running" as const) : ("rolled_back" as const)),
          Effect.sync(() => {
            alerts++;
          }),
        );
      expect((yield* check(false)).breaker).toBe("ready");
      expect(requests).toHaveLength(0);
      expect(yield* check(true)).toMatchObject({ launched: true, breaker: "running" });
      expect(yield* check(true)).toMatchObject({ launched: false, breaker: "running" });
      expect(JSON.parse(requests[0]!)).toMatchObject({
        workspaceStrategy: { type: "worktree", baseRef: "origin/main", startFromOrigin: true },
        modelSelection: { instanceId: "codex" },
        message: expect.stringContaining("helper-crash"),
      });
      expect(requests[0]).not.toContain(marker);
      active = false;
      expect(yield* check(true)).toMatchObject({
        launched: false,
        breaker: "cooldown",
        failures: 1,
      });
      yield* TestClock.adjust("1 hour");
      expect((yield* check(true)).launched).toBe(false);
      yield* fs.writeFileString(
        serverTracePath,
        span("Tandem.helperEnded", { how: "exited" }, -3600000),
      );
      expect(yield* check(true)).toMatchObject({ launched: false, breaker: "halted", failures: 2 });
      expect((yield* check(true)).breaker).toBe("halted");
      expect(requests).toHaveLength(2);
      expect(alerts).toBe(1);
      const state = path.join(stateDir, "tandem-repair.json");
      expect(yield* fs.readFileString(state)).not.toContain(marker);
      yield* fs.writeFileString(state, "{");
      expect(yield* Effect.isFailure(check(true))).toBe(true);
      expect(alerts).toBe(2);
      yield* fs.writeFileString(
        state,
        JSON.stringify({ lastAttempt: now, failures: 0, pending: "starting" }),
      );
      yield* fs.makeDirectory(state + ".lock");
      expect(yield* Effect.isFailure(check(true))).toBe(true);
      yield* fs.remove(state + ".lock");
      expect((yield* check(true)).breaker).toBe("halted");
      expect(alerts).toBe(4);
      expect(requests).toHaveLength(2);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "tandem-repair-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
);

it.effect(
  "detects ignores in the live session's actual trace projection without carrying speech",
  () =>
    Effect.gen(function* () {
      const lines: string[] = [];
      const record = yield* TandemTelemetry.recorder;
      const tracer = yield* makeLocalFileTracer({
        filePath: "unused",
        maxBytes: 1024,
        maxFiles: 1,
        batchWindowMs: 1000,
        sink: {
          filePath: "unused",
          push: (span) => {
            if (
              ["TandemSession.decide", "Tandem.playback", "Tandem.microphone"].includes(span.name)
            )
              lines.push(JSON.stringify(span));
          },
          flush: Effect.void,
          flushSync: () => {},
          close: () => Effect.void,
        },
      });
      yield* Effect.gen(function* () {
        const { session, decide } = yield* makeSession();
        for (let i = 0; i < 6; i++) {
          yield* session.hear({ ...said(marker, true), id: "u" + i });
          yield* decide({ actions: [{ kind: "ignore" }] });
        }
        yield* session.hear({ ...said(marker, true), id: "u6" });
        yield* decide({ actions: [], slip: { action: "open", target: marker } });
        yield* TandemSurface.traceAudio(record, {
          event: "microphone",
          cancelsEcho: false,
          bargeInEnabled: true,
          echoFallbackReason: "engine-failed",
        });
        yield* TandemSurface.traceAudio(record, {
          event: "audio-state",
          turn: 1,
          atMs: 510,
          cutOrResumed: "cut",
          cutReason: "barge-in",
          speechDetectedMs: 110,
          duckedMs: 190,
          cutLatencyMs: 400,
        });
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
      expect(lines.join("")).toContain('"actions":["slip"]');
      expect(lines.join("")).toContain('"slipLaunch":true');
      expect(lines.join("")).toContain('"echoFallbackReason":"engine-failed"');
      expect(lines.join("")).toContain('"cutLatencyMs":400');
      expect(lines.join("")).not.toContain(marker);
      expect(Health.analyze(1000, lines, []).anomalies).toContain("ignore-only");
      const timeline = yield* (yield* TandemTelemetry.TandemTelemetry).timeline;
      expect(timeline).toContain('"event":"tandem.playback","outcome":"cut","reason":"barge-in"');
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, TandemTelemetry.layerTest([]))),
    ),
);
