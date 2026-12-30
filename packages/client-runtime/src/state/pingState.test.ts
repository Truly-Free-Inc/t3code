import type { PingStateEvent, PingStateUpdate } from "@t3tools/contracts/pingState";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyPingStateEvent,
  createPingStateAtoms,
  EMPTY_PING_STATE,
  followPingState,
  saveLocalChanges,
  withLocalChanges,
  type PingStateLocalChange,
} from "./pingState.ts";
import { createAtomCommandScheduler } from "./runtime.ts";

const DESK = EnvironmentId.make("desk");
const configWith = (sidebar: boolean) =>
  ({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      pingFeatures: { ...DEFAULT_SERVER_SETTINGS.pingFeatures, sidebar },
    },
  }) as ServerConfig;

/** The Ping atoms on a connected client whose server answers these two calls. */
const openClient = Effect.fnUntraced(function* (server: {
  readonly events: () => Stream.Stream<PingStateEvent, TeamRelayError>;
  readonly update: (input: PingStateUpdate) => Effect.Effect<unknown, TeamRelayError>;
}) {
  const session = {
    client: {
      [WS_METHODS.teamRelayPingState]: server.events,
      [WS_METHODS.teamRelayPingStateUpdate]: server.update,
    },
  } as unknown as RpcSession;
  const target = new BearerConnectionTarget({
    environmentId: DESK,
    label: "Desk",
    connectionId: "desk",
  });
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      phase: "connected",
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(
      Option.some<PreparedConnection>({
        environmentId: DESK,
        label: "Desk",
        httpBaseUrl: "https://desk.example.test",
        socketUrl: "wss://desk.example.test/ws",
        httpAuthorization: { _tag: "Bearer", token: "token" },
        target,
      }),
    ),
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: (_environmentId, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_environmentId, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      // Who this client is signed in as.
      RpcHttp.layerRemoteHttpClient(async () =>
        Response.json({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: [],
            sessionMethods: [],
            sessionCookieName: "t3_session",
          },
          scopes: ["settings:write"],
        }),
      ),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const config = Atom.make<ServerConfig | null>(null);
  const ping = createPingStateAtoms(runtime, createAtomCommandScheduler(), () => config);
  return { ping, registry, config };
});

const starred = (value: boolean | null, updatedAt: number) => ({
  id: "star:g:launch" as const,
  value: value === null ? null : { starred: value },
  updatedAt,
});
const docsOf = (entry: ReturnType<typeof starred>) =>
  [{ doc: "sidebar", entries: [entry] }] as const;
const snapshot = (entry: ReturnType<typeof starred>): PingStateEvent => ({
  _tag: "snapshot",
  sync: "syncing",
  docs: docsOf(entry),
});

describe("Ping state on a client", () => {
  it("shows a change made here until the server has something as new", () => {
    let synced = applyPingStateEvent(EMPTY_PING_STATE, snapshot(starred(false, 10)));
    const shown = (changes: ReadonlyArray<PingStateLocalChange>) =>
      withLocalChanges("sidebar", synced, changes)?.["star:g:launch"]?.value;
    const pending: ReadonlyArray<PingStateLocalChange> = [
      {
        update: 1,
        doc: "sidebar",
        id: "star:g:launch",
        value: { starred: true },
        savedAt: null,
        snapshot: synced.snapshot,
      },
    ];
    expect(shown(pending)).toEqual({ starred: true });

    // Saved, but the subscription hasn't caught up: no flicker back to the old value.
    const saved = saveLocalChanges(pending, 1, { doc: "sidebar", entries: [starred(true, 20)] });
    expect(shown(saved)).toEqual({ starred: true });

    // Another computer removed it afterwards, and that is newer than the saved change.
    synced = applyPingStateEvent(synced, { _tag: "changed", docs: docsOf(starred(null, 30)) });
    expect(shown(saved)).toBe(null);
  });

  it.effect("asks again after the relay went away, and keeps showing what it had", () =>
    Effect.gen(function* () {
      const answers = [
        Stream.succeed(snapshot(starred(false, 10))),
        Stream.empty,
        Stream.succeed(snapshot(starred(true, 20))),
      ];
      const away = new TeamRelayError({ reason: "unreachable", detail: "The relay is away." });
      const states = yield* Queue.unbounded<unknown>();
      yield* followPingState(
        Stream.suspend(() => Stream.concat(answers.shift() ?? Stream.never, Stream.fail(away))),
      ).pipe(
        Stream.runForEach(({ docs, sync }) =>
          Queue.offer(states, [sync, docs.sidebar?.["star:g:launch"]?.value]),
        ),
        Effect.forkScoped,
      );
      const next = Queue.take(states);
      expect(yield* next).toEqual([null, undefined]);
      expect(yield* next).toEqual(["syncing", { starred: false }]);
      expect(yield* next).toEqual(["offline", { starred: false }]);
      yield* TestClock.adjust("1 second");
      expect(yield* next).toEqual(["offline", { starred: false }]);
      yield* TestClock.adjust("2 seconds");
      expect(yield* next).toEqual(["syncing", { starred: true }]);
    }),
  );

  it.effect("tells a row only about its own entry", () =>
    Effect.gen(function* () {
      const states = yield* Queue.unbounded<ReturnType<typeof applyPingStateEvent>>();
      const environments = EnvironmentRegistry.EnvironmentRegistry.of({
        followStream: () => Stream.fromQueue(states),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const { pingEntry, pingSyncStatus } = createPingStateAtoms(
        Atom.runtime(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments)),
        createAtomCommandScheduler(),
        () => Atom.make(null),
      );
      const environmentId = EnvironmentId.make("desk");
      const registry = AtomRegistry.make();
      const seen: unknown[] = [];
      registry.subscribe(pingEntry(environmentId, "sidebar", "star:g:launch"), (entry) =>
        seen.push(entry),
      );
      const statuses = yield* Queue.unbounded<unknown>();
      registry.subscribe(pingSyncStatus(environmentId), (sync) =>
        Queue.offerUnsafe(statuses, sync),
      );
      const other = { ...starred(true, 15), id: "star:g:design" as const };
      const first = applyPingStateEvent(EMPTY_PING_STATE, snapshot(starred(false, 10)));
      const away = applyPingStateEvent(first, { _tag: "stopped", reason: "unreachable" });
      const back = applyPingStateEvent(away, snapshot(starred(false, 10)));
      const more = applyPingStateEvent(back, {
        _tag: "changed",
        docs: [{ doc: "sidebar", entries: [other] }],
      });
      const changed = applyPingStateEvent(more, {
        _tag: "changed",
        docs: docsOf(starred(true, 20)),
      });
      // One at a time: an atom shows only the last of what arrives together.
      for (const [state, sync] of [
        [first, "syncing"],
        [away, "offline"],
        [back, "syncing"],
        [{ ...more, sync: "offline" }, "offline"],
        [changed, "syncing"],
      ] as const) {
        yield* Queue.offer(states, state);
        expect(yield* Queue.take(statuses)).toBe(sync);
      }
      expect(seen).toEqual([
        { value: { starred: false }, updatedAt: 10 },
        { value: { starred: true }, updatedAt: 20 },
      ]);
      registry.dispose();
    }),
  );

  it.effect("asks nothing more while every flag is off, until one turns on", () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<string>();
      let on = false;
      const { ping, registry, config } = yield* openClient({
        events: () =>
          Stream.unwrap(
            Queue.offer(asked, on ? "on" : "off").pipe(
              Effect.as(
                on
                  ? Stream.concat(Stream.succeed(snapshot(starred(true, 10))), Stream.never)
                  : Stream.fail(new TeamRelayError({ reason: "disabled", detail: "Off." })),
              ),
            ),
          ),
        update: () => Effect.die("unused"),
      });
      registry.set(config, configWith(false));
      const seen = yield* Queue.unbounded<unknown>();
      registry.subscribe(ping.pingEntry(DESK, "sidebar", "star:g:launch"), (entry) =>
        Queue.offerUnsafe(seen, entry?.value),
      );
      registry.mount(ping.pingDocument(DESK, "sidebar"));
      expect(yield* Queue.take(asked)).toBe("off");
      yield* TestClock.adjust("10 minutes");
      expect(yield* Queue.size(asked)).toBe(0);

      on = true;
      registry.set(config, configWith(true));
      expect(yield* Queue.take(seen)).toEqual({ starred: true });
      expect(yield* Queue.take(asked)).toBe("on");
      // Another setting changing doesn't start over.
      registry.set(config, configWith(true));
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.size(asked)).toBe(0);
    }),
  );

  it.effect("goes back to the last saved value when an edit is refused", () =>
    Effect.gen(function* () {
      const ready = yield* Queue.unbounded<void>();
      const answers = [
        Effect.succeed({ doc: "sidebar", entries: [starred(true, 20)] }),
        Effect.fail(new TeamRelayError({ reason: "conflict", detail: "It changed." })),
      ];
      // The subscription never gets to tell what was saved.
      const { ping, registry } = yield* openClient({
        events: () => Stream.concat(Stream.succeed(snapshot(starred(false, 10))), Stream.never),
        update: () => answers.shift() ?? Effect.die("unexpected"),
      });
      const row = ping.pingEntry(DESK, "sidebar", "star:g:launch");
      const seen: unknown[] = [];
      registry.subscribe(row, (entry) => {
        seen.push(entry);
        if (seen.length === 1) Queue.offerUnsafe(ready, undefined);
      });
      yield* Queue.take(ready);
      const edit = (value: boolean | null) =>
        ping.updatePingState.run(registry, {
          environmentId: DESK,
          input: {
            doc: "sidebar",
            changes: [{ id: "star:g:launch", value: value === null ? null : { starred: value } }],
          },
        });
      yield* edit(true);
      expect(registry.get(row)).toEqual({ value: { starred: true }, updatedAt: 20 });
      // However long that takes.
      yield* TestClock.adjust("1 hour");
      expect(registry.get(row)).toEqual({ value: { starred: true }, updatedAt: 20 });
      expect((yield* Effect.flip(edit(null))) as unknown).toMatchObject({ reason: "conflict" });
      // The refused removal showed in between.
      expect(seen).toContain(null);
      expect(registry.get(row)).toEqual({ value: { starred: true }, updatedAt: 20 });
    }),
  );

  it.effect("shows an import only where nobody set or removed anything", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<PingStateEvent>();
      const other = { ...starred(false, 40), id: "star:g:design" as const };
      const { ping, registry } = yield* openClient({
        events: () => Stream.fromQueue(events),
        // Another computer set the second one, which this client hasn't heard yet.
        update: () => Effect.succeed({ doc: "sidebar", entries: [starred(null, 10), other] }),
      });
      const seen: unknown[] = [];
      const ready = yield* Queue.unbounded<void>();
      const [removed, added] = (["star:g:launch", "star:g:design"] as const).map((id) =>
        ping.pingEntry(DESK, "sidebar", id),
      );
      registry.subscribe(removed!, (entry) => seen.push(entry));
      registry.subscribe(added!, (entry) => seen.push(entry));
      registry.subscribe(ping.pingDocument(DESK, "sidebar"), () =>
        Queue.offerUnsafe(ready, undefined),
      );
      yield* Queue.offer(events, snapshot(starred(null, 10)));
      yield* Queue.take(ready);
      yield* ping.updatePingState.run(registry, {
        environmentId: DESK,
        input: {
          doc: "sidebar",
          import: true,
          changes: [
            { id: "star:g:launch", value: { starred: true } },
            { id: "star:g:design", value: { starred: true } },
          ],
        },
      });
      expect(registry.get(removed!)).toBe(null);
      expect(seen).toEqual([
        { value: { starred: true }, updatedAt: 1 },
        { value: { starred: false }, updatedAt: 40 },
      ]);
    }),
  );

  it.effect("lets go of a saved edit once the server tells everything anew", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<PingStateEvent>();
      const { ping, registry } = yield* openClient({
        events: () => Stream.fromQueue(events),
        update: () => Effect.succeed({ doc: "sidebar", entries: [starred(true, 20)] }),
      });
      const row = ping.pingEntry(DESK, "sidebar", "star:g:launch");
      const seen = yield* Queue.unbounded<unknown>();
      registry.subscribe(row, (entry) => Queue.offerUnsafe(seen, entry));
      yield* Queue.offer(events, snapshot(starred(false, 10)));
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: false }, updatedAt: 10 });
      yield* ping.updatePingState.run(registry, {
        environmentId: DESK,
        input: {
          doc: "sidebar",
          changes: [{ id: "star:g:launch", value: { starred: true } }],
        },
      });
      // At once, then as saved.
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: true }, updatedAt: 10 });
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: true }, updatedAt: 20 });

      // That computer is on another relay now, where this person has nothing.
      yield* Queue.offer(events, {
        _tag: "snapshot",
        sync: "syncing",
        docs: [{ doc: "sidebar", entries: [] }],
      });
      expect(yield* Queue.take(seen)).toBe(null);
    }),
  );

  it.effect("doesn't show an edit on another relay when its save is confirmed late", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<PingStateEvent>();
      const asked = yield* Deferred.make<void>();
      const confirmed = yield* Deferred.make<void>();
      const { ping, registry } = yield* openClient({
        events: () => Stream.fromQueue(events),
        update: () =>
          Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(Deferred.await(confirmed)),
            Effect.as({ doc: "sidebar" as const, entries: [starred(true, 20)] }),
          ),
      });
      const row = ping.pingEntry(DESK, "sidebar", "star:g:launch");
      const seen = yield* Queue.unbounded<unknown>();
      registry.subscribe(row, (entry) => Queue.offerUnsafe(seen, entry));
      yield* Queue.offer(events, snapshot(starred(false, 10)));
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: false }, updatedAt: 10 });
      const saving = yield* Effect.forkChild(
        ping.updatePingState.run(registry, {
          environmentId: DESK,
          input: {
            doc: "sidebar",
            changes: [{ id: "star:g:launch", value: { starred: true } }],
          },
        }),
      );
      yield* Deferred.await(asked);
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: true }, updatedAt: 10 });

      yield* Queue.offer(events, {
        _tag: "snapshot",
        sync: "syncing",
        docs: [{ doc: "sidebar", entries: [] }],
      });
      expect(yield* Queue.take(seen)).toEqual({ value: { starred: true }, updatedAt: 0 });
      yield* Deferred.succeed(confirmed, undefined);
      yield* Fiber.join(saving);
      expect(registry.get(row)).toBe(null);
    }),
  );
});
