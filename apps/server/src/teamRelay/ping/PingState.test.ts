import { describe, expect, it } from "@effect/vitest";
import {
  pingStateValue,
  type PingStateDocument,
  type PingStateEvent,
} from "@t3tools/contracts/pingState";
import type { PingFeatures } from "@t3tools/contracts/pingFeatures";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  ALICE_KEY,
  ALICE_LAPTOP,
  ALICE_LAPTOP_KEY,
  makeFakeRelay,
  memorySecrets,
  NOW,
  RELAY_URL,
  type FakeRelay,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { KIND, tagValue } from "../nostr.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import { newerEntries, type RawEntry } from "./pingDocuments.ts";
import * as PingState from "./PingState.ts";

const ALL_ON = {
  sidebar: true,
  later: true,
  drafts: true,
  scheduledSend: true,
  threads: true,
  notifications: true,
  activity: true,
} satisfies Partial<PingFeatures>;

/** One of the person's computers: its own key, settings and saved files. */
const openComputer = (
  fake: FakeRelay,
  key: Uint8Array,
  options: {
    readonly features?: Partial<PingFeatures>;
    readonly files?: Map<string, Uint8Array>;
  } = {},
) => {
  const files = options.files ?? new Map<string, Uint8Array>();
  files.set("team-relay-nostr-key", key);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    ServerSettings.ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      pingFeatures: options.features ?? ALL_ON,
    }),
    memorySecrets(files),
  );
  return PingState.layer.pipe(
    Layer.provide(TeamRelayChat.layer),
    Layer.provide(TeamRelay.layer),
    Layer.provideMerge(base),
    Layer.fresh,
    Layer.build,
    Effect.map((context) => ({
      ping: Context.get(context, PingState.PingState),
      settings: Context.get(context, ServerSettings.ServerSettingsService),
    })),
  );
};

/** Waits until one of this computer's documents holds `id`, as a client would see it. */
const watch = Effect.fnUntraced(function* (ping: PingState.PingState["Service"]) {
  const events = yield* Queue.unbounded<PingStateEvent>();
  yield* ping.changes.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const until = (doc: PingStateDocument, id: string): Effect.Effect<unknown> =>
    Queue.take(events).pipe(
      Effect.flatMap((event) => {
        const entry = event.docs
          .filter((item) => item.doc === doc)
          .flatMap((item): ReadonlyArray<{ id: string; value: unknown }> => item.entries)
          .find((item) => item.id === id);
        return entry ? Effect.succeed(entry.value) : until(doc, id);
      }),
    );
  // The snapshot: this computer is connected and listening.
  const snapshot = yield* Queue.take(events);
  return { until, snapshot };
});

const withRelay = <A, E, R>(
  options: Parameters<typeof makeFakeRelay>[0],
  body: (fake: FakeRelay) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fake = yield* makeFakeRelay(options);
    yield* TestClock.setTime(NOW * 1000);
    return yield* body(fake);
  });

const section = (name: string, order: number) => ({ name, order });

describe("merging Ping state", () => {
  const entry = (value: unknown, updatedAt: number): RawEntry => ({ value, updatedAt });
  const merge = (...sides: ReadonlyArray<Record<string, RawEntry>>) => {
    const held = new Map<string, RawEntry>();
    for (const side of sides)
      for (const [id, newer] of newerEntries(held, Object.entries(side))) held.set(id, newer);
    return Object.fromEntries(held);
  };

  it("ends the same whichever order computers hear from each other", () => {
    const a = { x: entry("a", 1), removed: entry(null, 5), tie: entry("a", 3), onlyA: entry(1, 1) };
    const b = { x: entry("b", 2), removed: entry("b", 4), tie: entry("b", 3), onlyB: entry(2, 1) };
    const c = { x: entry("c", 1), removed: entry("c", 5), tie: entry(null, 3) };
    const expected = {
      x: entry("b", 2),
      // Set and removed in the same millisecond: the greater JSON, `null`, on every computer.
      removed: entry(null, 5),
      tie: entry(null, 3),
      onlyA: entry(1, 1),
      onlyB: entry(2, 1),
    };
    for (const order of [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
      [a, b, a, c, b],
    ])
      expect(merge(...order)).toEqual(expected);
  });
});

describe("PingState", () => {
  it.effect("keeps what two of a person's computers each changed", () =>
    withRelay({ checkLevels: true, laptops: true, appData: true }, (fake) =>
      Effect.gen(function* () {
        const desktop = yield* openComputer(fake, ALICE_KEY);
        const laptop = yield* openComputer(fake, ALICE_LAPTOP_KEY);
        const onDesktop = yield* watch(desktop.ping);
        const onLaptop = yield* watch(laptop.ping);

        yield* desktop.ping.update({
          doc: "sidebar",
          changes: [{ id: "section:work", value: section("Secret project", 1) }],
        });
        yield* laptop.ping.update({
          doc: "sidebar",
          changes: [{ id: "section:home", value: section("Home", 2) }],
        });
        yield* onDesktop.until("sidebar", "section:work");
        yield* onLaptop.until("sidebar", "section:home");
        yield* TestClock.adjust("1 second");
        yield* onDesktop.until("sidebar", "section:home");
        yield* onLaptop.until("sidebar", "section:work");

        const read = yield* desktop.ping.read("sidebar");
        expect(read).toEqual(yield* laptop.ping.read("sidebar"));
        expect(Object.keys(read).sort()).toEqual(["section:home", "section:work"]);
        expect(pingStateValue(read, "section:home")?.name).toBe("Home");
        // The relay stores only ciphertext.
        expect(fake.events.some((event) => event.content.includes("Secret project"))).toBe(false);

        // A removal beats the other computer's older value.
        yield* TestClock.adjust("1 second");
        yield* laptop.ping.update({
          doc: "sidebar",
          changes: [{ id: "section:work", value: null }],
        });
        yield* TestClock.adjust("1 second");
        expect(yield* onDesktop.until("sidebar", "section:work")).toBe(null);
      }),
    ),
  );

  it.effect("sends everything to a computer that signs in later", () =>
    withRelay({ checkLevels: true, appData: true }, (fake) =>
      Effect.gen(function* () {
        const desktop = yield* openComputer(fake, ALICE_KEY);
        yield* watch(desktop.ping);
        yield* desktop.ping.update({
          doc: "threads",
          changes: [{ id: `launch:${"a".repeat(64)}`, value: { follow: true } }],
        });
        yield* TestClock.adjust("1 second");

        fake.people.set(ALICE_LAPTOP, [...fake.people.values()][0]!);
        const laptop = yield* openComputer(fake, ALICE_LAPTOP_KEY);
        const onLaptop = yield* watch(laptop.ping);
        expect(onLaptop.snapshot.docs.flatMap((doc) => [...doc.entries])).toEqual([]);
        // The laptop's own first change shows the desktop a key it doesn't know.
        yield* laptop.ping.update({
          doc: "notifications",
          changes: [{ id: "prefs", value: { keywords: ["launch"] } }],
        });
        yield* TestClock.adjust("1 second");
        yield* fake.next(
          (event) =>
            event.kind === KIND.appData &&
            tagValue(event, "d")?.endsWith(ALICE_LAPTOP) === false &&
            event.pubkey === ALICE_LAPTOP,
        );
        yield* TestClock.adjust("1 second");
        expect(yield* onLaptop.until("threads", `launch:${"a".repeat(64)}`)).toEqual({
          follow: true,
        });
      }),
    ),
  );

  it.effect("still saves here when the relay refuses app data", () =>
    withRelay({ checkLevels: true }, (fake) =>
      Effect.gen(function* () {
        const files = new Map<string, Uint8Array>();
        const change = {
          doc: "later",
          changes: [
            {
              id: "item-1",
              value: { conversationKey: "g:launch", state: "in_progress", createdAt: NOW },
            },
          ],
        } as const;
        yield* Effect.gen(function* () {
          const { ping } = yield* openComputer(fake, ALICE_KEY, { files });
          yield* ping.update(change);
          yield* TestClock.adjust("1 second");
        }).pipe(Effect.scoped);
        const { ping } = yield* openComputer(fake, ALICE_KEY, { files });
        expect(pingStateValue(yield* ping.read("later"), "item-1")).toEqual(
          change.changes[0].value,
        );
      }),
    ),
  );

  it.effect("refuses a document whose flag is off, and drafts of confidential messages", () =>
    withRelay({ checkLevels: true, appData: true }, (fake) =>
      Effect.gen(function* () {
        const { ping, settings } = yield* openComputer(fake, ALICE_KEY, { features: {} });
        const draft = (id: string) =>
          ping.update({
            doc: "drafts",
            changes: [{ id, value: { text: "hi", attachments: [], updatedAt: NOW } }],
          });
        expect((yield* Effect.flip(draft("g:launch"))).reason).toBe("disabled");
        expect((yield* Effect.flip(ping.read("drafts"))).reason).toBe("disabled");
        expect((yield* ping.changes.pipe(Stream.runDrain, Effect.flip)).reason).toBe("disabled");

        yield* settings.updateSettings({ pingFeatures: { drafts: true } });
        yield* draft("g:launch");
        expect((yield* Effect.flip(draft(`c:${"b".repeat(64)}`))).reason).toBe("refused");
        expect(Object.keys(yield* ping.read("drafts"))).toEqual(["g:launch"]);
        // The other flags stayed as they were.
        expect((yield* Effect.flip(ping.read("later"))).reason).toBe("disabled");
      }),
    ),
  );
});
