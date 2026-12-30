import type { PingStateEvent } from "@t3tools/contracts/pingState";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentRegistry from "../connection/registry.ts";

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

const starred = (value: boolean | null, updatedAt: number) => ({
  id: "conversation:g:launch" as const,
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
      withLocalChanges("sidebar", synced.docs.sidebar!, changes)["conversation:g:launch"]?.value;
    const pending: ReadonlyArray<PingStateLocalChange> = [
      {
        update: 1,
        doc: "sidebar",
        id: "conversation:g:launch",
        value: { starred: true },
        savedAt: null,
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
          Queue.offer(states, [sync, docs.sidebar?.["conversation:g:launch"]?.value]),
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
      );
      const environmentId = EnvironmentId.make("desk");
      const registry = AtomRegistry.make();
      const seen: unknown[] = [];
      registry.subscribe(pingEntry(environmentId, "sidebar", "conversation:g:launch"), (entry) =>
        seen.push(entry),
      );
      const statuses = yield* Queue.unbounded<unknown>();
      registry.subscribe(pingSyncStatus(environmentId), (sync) =>
        Queue.offerUnsafe(statuses, sync),
      );
      const other = { ...starred(true, 15), id: "conversation:g:design" as const };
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
});
