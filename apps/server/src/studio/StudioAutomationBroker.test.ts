import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import type {
  StudioAutomationRequest,
  StudioAutomationStreamEvent,
  StudioHostStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as StudioAutomationBroker from "./StudioAutomationBroker.ts";

const makeBroker = StudioAutomationBroker.make.pipe(Effect.provide(NodeCrypto.layer));

const status = (overrides: Partial<StudioHostStatus> = {}): StudioHostStatus => ({
  open: false,
  focused: false,
  threadId: null,
  appId: null,
  documentPath: null,
  dirty: false,
  files: false,
  api: false,
  ...overrides,
});

interface Delivered extends StudioAutomationRequest {
  readonly clientId: string;
  readonly connectionId: string;
}

type Broker = StudioAutomationBroker.StudioAutomationBroker["Service"];

/** Connects a host, reports its status and collects the requests it receives. */
const connectHost = Effect.fn(function* (
  broker: Broker,
  clientId: string,
  hostStatus: StudioHostStatus | null,
  delivered: Queue.Queue<Delivered>,
) {
  const connected = yield* Queue.unbounded<string>();
  yield* Stream.runForEach(broker.connect({ clientId }), (event: StudioAutomationStreamEvent) =>
    event.type === "connected"
      ? Queue.offer(connected, event.connectionId)
      : Queue.offer(delivered, { ...event.request, clientId, connectionId: event.connectionId }),
  ).pipe(Effect.forkScoped);
  const connectionId = yield* Queue.take(connected);
  if (hostStatus) yield* broker.report({ clientId, connectionId, status: hostStatus });
  return connectionId;
});

const answer = (broker: Broker, request: Delivered, result: unknown) =>
  broker.respond({
    clientId: request.clientId,
    connectionId: request.connectionId,
    requestId: request.requestId,
    ok: true,
    result,
  });

it.effect("routes to the host showing Studio for the thread, then any open, focused, newest", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "older", status(), delivered);
    yield* connectHost(broker, "newer", status(), delivered);

    const routedTo = Effect.fn(function* (threadId: string | null) {
      const call = yield* broker
        .invoke({ threadId, operation: "open", appId: "photocraft" })
        .pipe(Effect.forkScoped);
      const request = yield* Queue.take(delivered);
      yield* answer(broker, request, null);
      yield* Fiber.join(call);
      return request.clientId;
    });

    expect(yield* routedTo("thread-1")).toBe("newer");
    yield* connectHost(broker, "focused", status({ focused: true }), delivered);
    yield* connectHost(broker, "newest", status(), delivered);
    expect(yield* routedTo("thread-1")).toBe("focused");
    yield* connectHost(
      broker,
      "open-other",
      status({ open: true, threadId: "thread-2" }),
      delivered,
    );
    expect(yield* routedTo("thread-1")).toBe("open-other");
    yield* connectHost(
      broker,
      "open-mine",
      status({ open: true, threadId: "thread-1" }),
      delivered,
    );
    yield* connectHost(broker, "open-later", status({ open: true, threadId: null }), delivered);
    expect(yield* routedTo("thread-1")).toBe("open-mine");
    expect(yield* routedTo(null)).toBe("open-later");
    // Among hosts showing Studio, focus beats recency.
    yield* connectHost(broker, "open-focused", status({ open: true, focused: true }), delivered);
    yield* connectHost(broker, "open-last", status({ open: true }), delivered);
    expect(yield* routedTo(null)).toBe("open-focused");
  }),
);

it.effect("sends open to a host not showing Studio and returns its answer", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "client-1", status(), delivered);

    const call = yield* broker
      .invoke({ threadId: "thread-1", operation: "open", appId: "vectorcraft", path: "a.svg" })
      .pipe(Effect.forkScoped);
    const request = yield* Queue.take(delivered);
    expect(request).toMatchObject({
      requestId: "studio-0",
      operation: "open",
      threadId: "thread-1",
      appId: "vectorcraft",
      path: "a.svg",
      timeoutMs: 120_000,
    });
    const opened = status({ open: true, appId: "vectorcraft", api: true });
    yield* answer(broker, request, opened);
    expect(yield* Fiber.join(call)).toEqual(opened);

    // The open's answer is the window's new status: a command can follow before its next report.
    const run = yield* broker
      .invoke({ threadId: "thread-1", operation: "request", method: "commands" })
      .pipe(Effect.forkScoped);
    const command = yield* Queue.take(delivered);
    yield* answer(broker, command, ["shape.add"]);
    expect(yield* Fiber.join(run)).toEqual(["shape.add"]);
  }),
);

it.effect("explains why a request cannot run", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();

    const noHost = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(noHost).toMatchObject({
      reason: "no-host",
      message: "No Hub window is connected to this environment. Ask the user to open The Hub.",
    });

    yield* connectHost(broker, "client-1", status({ focused: true }), delivered);
    const notOpen = yield* broker
      .invoke({ threadId: null, operation: "request", method: "engine.execute" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(notOpen).toMatchObject({
      reason: "not-open",
      message: "Studio isn't open in any Hub window. Call studio_open_app first.",
    });

    yield* connectHost(broker, "client-2", status({ open: true, appId: "figcraft" }), delivered);
    const unsupported = yield* broker
      .invoke({ threadId: null, operation: "request", method: "engine.execute" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(unsupported).toMatchObject({
      reason: "unsupported",
      message:
        "FigCraft in this Hub can't take agent commands yet (its version has no command API).",
    });

    // The expected app is checked on the window the request would go to, before anything is sent.
    yield* connectHost(
      broker,
      "client-3",
      status({ open: true, appId: "soundcraft", api: true }),
      delivered,
    );
    const wrongApp = yield* broker
      .invoke({
        threadId: null,
        operation: "request",
        method: "engine.execute",
        expectAppId: "vectorcraft",
      })
      .pipe(Effect.asVoid, Effect.flip);
    expect(wrongApp).toMatchObject({
      reason: "wrong-app",
      message: "SoundCraft is open, not VectorCraft. Call studio_open_app first.",
    });
    expect(yield* Queue.size(delivered)).toBe(0);
  }),
);

it.effect("passes the host's failure sentence to the agent", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "client-1", status({ open: true, api: true }), delivered);

    const call = yield* broker
      .invoke({ threadId: null, operation: "request", method: "engine.execute" })
      .pipe(Effect.asVoid, Effect.flip, Effect.forkScoped);
    const request = yield* Queue.take(delivered);
    yield* broker.respond({
      clientId: request.clientId,
      connectionId: request.connectionId,
      requestId: request.requestId,
      ok: false,
      error: "No layer is selected.",
    });
    expect(yield* Fiber.join(call)).toMatchObject({
      reason: "app-error",
      message: "No layer is selected.",
    });
  }),
);

it.effect("refuses a request past the window's pending limit without sending it", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "client-1", status({ open: true }), delivered);

    for (let index = 0; index < 32; index += 1) {
      yield* broker.invoke({ threadId: null, operation: "status" }).pipe(Effect.forkScoped);
      yield* Queue.take(delivered);
    }
    const busy = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.asVoid, Effect.flip);
    expect(busy).toMatchObject({
      reason: "busy",
      message:
        "Studio has too many requests waiting in that window; nothing was sent. Wait a moment and retry.",
    });
    expect(yield* Queue.size(delivered)).toBe(0);
  }),
);

it.effect("times out after the request's timeout plus grace", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "client-1", status({ open: true }), delivered);

    const call = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.asVoid, Effect.flip, Effect.forkScoped);
    const request = yield* Queue.take(delivered);
    expect(request.timeoutMs).toBe(30_000);
    yield* TestClock.adjust("30 seconds");
    expect(call.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(call)).toMatchObject({ reason: "timeout" });

    // A late answer for a dropped request is ignored.
    yield* answer(broker, request, status());
  }),
);

it.effect("fails pending requests when a newer connection replaces the host", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    const first = yield* connectHost(broker, "client-1", status({ open: true }), delivered);

    const call = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.asVoid, Effect.flip, Effect.forkScoped);
    yield* Queue.take(delivered);
    const second = yield* connectHost(broker, "client-1", null, delivered);

    expect(second).not.toBe(first);
    expect(yield* Fiber.join(call)).toMatchObject({ reason: "disconnected" });
    // The replacement has not reported yet, and the old connection's report is ignored.
    yield* broker.report({ clientId: "client-1", connectionId: first, status: status() });
    expect(yield* broker.hosts).toEqual([]);
  }),
);

it.effect("ignores an answer from a different connection", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    yield* connectHost(broker, "client-1", status({ open: true }), delivered);

    const call = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.forkScoped);
    const request = yield* Queue.take(delivered);
    yield* answer(broker, { ...request, connectionId: "someone-else" }, "wrong");
    yield* Effect.yieldNow;
    expect(call.pollUnsafe()).toBeUndefined();
    yield* answer(broker, request, "right");
    expect(yield* Fiber.join(call)).toBe("right");
  }),
);

it.effect("forgets a host whose stream ends and fails its pending requests", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Queue.unbounded<Delivered>();
    const host = yield* Stream.runForEach(broker.connect({ clientId: "client-1" }), (event) =>
      event.type === "connected"
        ? broker.report({
            clientId: "client-1",
            connectionId: event.connectionId,
            status: status({ open: true }),
          })
        : Queue.offer(delivered, {
            ...event.request,
            clientId: "client-1",
            connectionId: event.connectionId,
          }),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    expect(yield* broker.hosts).toHaveLength(1);

    const call = yield* broker
      .invoke({ threadId: null, operation: "status" })
      .pipe(Effect.asVoid, Effect.flip, Effect.forkScoped);
    yield* Queue.take(delivered);
    yield* Fiber.interrupt(host);

    expect(yield* Fiber.join(call)).toMatchObject({ reason: "disconnected" });
    expect(yield* broker.hosts).toEqual([]);
  }),
);
