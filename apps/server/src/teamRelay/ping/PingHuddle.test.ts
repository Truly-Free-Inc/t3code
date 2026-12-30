import { describe, expect, it } from "@effect/vitest";
import type {
  PingHuddleEvent,
  PingHuddleJoinInput,
  PingHuddleParticipant,
  PingHuddleSignal,
  PingHuddlesState,
} from "@t3tools/contracts/pingHuddle";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  ALICE,
  ALICE_KEY,
  ALICE_LAPTOP_KEY,
  BOB,
  BOB_KEY,
  bobConnection,
  CAROL,
  CAROL_KEY,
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
import * as PingHuddle from "./PingHuddle.ts";
import { buildNotice, buildSignals, MAX_SIGNAL_BYTES, readSignal } from "./PingHuddleSignals.ts";

const MEDIA = { audio: true, video: false, screenSince: null };
const session = (name: string) => `session-${name}`;
const joinInput = (
  groupId: string,
  name: string,
  huddle: PingHuddleJoinInput["huddle"] = null,
): PingHuddleJoinInput => ({
  groupId,
  sessionId: session(name),
  media: MEDIA,
  huddle,
  joinedAt: null,
});

/** One computer: its own key and settings. */
const openComputer = Effect.fnUntraced(function* (
  fake: FakeRelay,
  key: Uint8Array,
  huddles = true,
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    ServerSettings.ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      pingFeatures: { huddles },
    }),
    memorySecrets(new Map([["team-relay-nostr-key", key]])),
  );
  const context = yield* PingHuddle.layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provide(TeamRelay.layer),
    Layer.provideMerge(base),
    Layer.fresh,
    Layer.build,
    Scope.provide(scope),
  );
  const huddle = Context.get(context, PingHuddle.PingHuddle);
  return {
    act: huddle.act,
    chat: Context.get(context, TeamRelayChat.TeamRelayChat),
    settings: Context.get(context, ServerSettings.ServerSettingsService),
    /** The computer is gone at once, without a word to anyone. */
    crash: Scope.close(scope, Exit.void),
    /** Everything the state stream said, the newest last. */
    watch: Effect.gen(function* () {
      const states: PingHuddlesState[] = [];
      yield* huddle.huddles.pipe(
        Stream.runForEach((state) => Effect.sync(() => states.push(state))),
        Effect.forkIn(scope),
      );
      yield* pass("1 second");
      return () => states.at(-1)!;
    }),
    /** A client in a huddle. `close` is its connection dropping. */
    join: (input: PingHuddleJoinInput) =>
      Effect.gen(function* () {
        const events: PingHuddleEvent[] = [];
        const own = yield* Scope.fork(scope);
        let error: string | null = null;
        yield* huddle.join(input).pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.catch((failure) => Effect.sync(() => (error = failure.detail))),
          Effect.forkIn(own),
        );
        yield* pass("1 second");
        const last = <Tag extends PingHuddleEvent["_tag"]>(tag: Tag) =>
          events.findLast(
            (event): event is Extract<PingHuddleEvent, { _tag: Tag }> => event._tag === tag,
          );
        return {
          events,
          error: () => error,
          huddle: () => last("joined")!.huddle,
          people: () =>
            (last("participants")?.participants ?? []).map(
              ({ sessionId }: PingHuddleParticipant) => sessionId,
            ),
          signals: () => events.filter((event) => event._tag === "signal"),
          close: Scope.close(own, Exit.void),
        };
      }),
  };
});

/** Time as computers have it: what one timer sets off is done before the next one is due. */
const pass = Effect.fnUntraced(function* (duration: Duration.Input) {
  for (let left = Duration.toMillis(duration); left > 0; left -= 500) {
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    yield* TestClock.adjust(Math.min(500, left));
  }
  yield* Effect.repeat(Effect.yieldNow, { times: 50 });
});

const setup = Effect.fnUntraced(function* (
  options: Partial<Parameters<typeof makeFakeRelay>[0]> = {},
) {
  const fake = yield* makeFakeRelay({ checkLevels: true, huddles: true, ...options });
  yield* TestClock.setTime(NOW * 1_000);
  const alice = yield* openComputer(fake, ALICE_KEY);
  const { groupId } = yield* alice.chat.act({ _tag: "startDm", people: [BOB] });
  return { fake, alice, groupId: groupId! };
});

const messagesIn = (fake: FakeRelay, groupId: string) =>
  fake.events.filter((event) => event.kind === KIND.chat && tagValue(event, "h") === groupId);

const SDP = `v=0\r\n${Array.from({ length: 120 }, (_, i) => `a=rtpmap:${i} VP8/90000`).join("\r\n")}`;
const offer = { _tag: "offer", connection: "connection-1", sdp: SDP } satisfies PingHuddleSignal;
const address = {
  secretKey: ALICE_KEY,
  groupId: "general",
  huddleId: "huddle-1",
  nowMs: NOW * 1_000,
};
const seal = (signal: PingHuddleSignal) => ({
  from: session("alice"),
  to: session("bob"),
  signal,
});

describe("huddle signals", () => {
  it("only the other computer reads how to connect", () => {
    const [event] = buildSignals(address, BOB, seal(offer))!;
    expect(event!.tags).toEqual([
      ["h", "general"],
      ["huddle", "huddle-1"],
      ["type", "offer"],
      ["expiration", String(NOW + 30)],
      ["p", BOB],
    ]);
    expect(JSON.stringify(event).length).toBeLessThanOrEqual(MAX_SIGNAL_BYTES);
    expect(event!.content).not.toContain("rtpmap");
    expect(readSignal(event!, BOB, BOB_KEY)).toEqual({
      _tag: "sealed",
      groupId: "general",
      huddleId: "huddle-1",
      from: ALICE,
      sealed: seal(offer),
    });
    // A key that isn't named, even with the event in hand.
    expect(readSignal(event!, CAROL, CAROL_KEY)).toBeNull();
    expect(
      readSignal({ ...event!, tags: [...event!.tags.slice(0, 4), ["p", CAROL]] }, CAROL, CAROL_KEY),
    ).toBeNull();
  });

  it("splits candidates over events that fit, and refuses a description that can't", () => {
    const noise = (length: number, seed: number) => {
      let x = seed;
      return Array.from({ length }, () => {
        x = (x * 48_271) % 2_147_483_647;
        return String.fromCharCode(33 + (x % 90));
      }).join("");
    };
    const candidates = Array.from({ length: 40 }, (_, i) => ({
      candidate: noise(400, i + 1),
      sdpMid: "0",
      sdpMLineIndex: 0,
    }));
    const events = buildSignals(
      address,
      BOB,
      seal({ _tag: "candidates", connection: "connection-1", candidates }),
    )!;
    expect(events.length).toBeGreaterThan(1);
    for (const event of events)
      expect(JSON.stringify(event).length).toBeLessThanOrEqual(MAX_SIGNAL_BYTES);
    const heard = events.flatMap((event) => {
      const signal = readSignal(event, BOB, BOB_KEY);
      return signal?._tag === "sealed" && signal.sealed.signal._tag === "candidates"
        ? signal.sealed.signal.candidates
        : [];
    });
    expect(heard).toEqual(candidates);
    expect(buildSignals(address, BOB, seal({ ...offer, sdp: noise(60_000, 7) }))).toBeNull();
  });
});

describe("PingHuddle", () => {
  it.effect("starts, joins, passes signals to one session and sums up at the end", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup({ laptops: true });
      const bob = yield* openComputer(fake, BOB_KEY);
      const laptop = yield* openComputer(fake, ALICE_LAPTOP_KEY);
      const seen = yield* bob.watch;
      const seenOnLaptop = yield* laptop.watch;

      const atAlice = yield* alice.join(joinInput(groupId, "alice"));
      yield* pass("2 seconds");
      const { rootId } = atAlice.huddle();
      expect(messagesIn(fake, groupId).map((event) => event.id)).toEqual([rootId]);
      expect(seen().huddles.map(({ huddle }) => huddle.rootId)).toEqual([rootId]);

      const atBob = yield* bob.join(joinInput(groupId, "bob", atAlice.huddle()));
      yield* pass("1 second");
      const both = [session("alice"), session("bob")];
      expect(atAlice.people()).toEqual(both);
      expect(atBob.people()).toEqual(both);
      expect(seenOnLaptop().huddles[0]!.participants).toHaveLength(2);

      yield* alice.act({
        _tag: "signal",
        sessionId: session("alice"),
        to: { pubkey: BOB, sessionId: session("bob") },
        signal: offer,
      });
      yield* pass("1 second");
      expect(atBob.signals()).toEqual([
        { _tag: "signal", from: { pubkey: ALICE, sessionId: session("alice") }, signal: offer },
      ]);
      expect(atAlice.signals()).toEqual([]);

      yield* pass("5 minutes");
      expect(atAlice.people()).toEqual(both);
      yield* alice.act({ _tag: "leave", sessionId: session("alice") });
      yield* pass("1 second");
      expect(atBob.people()).toEqual([session("bob")]);
      yield* bob.act({ _tag: "leave", sessionId: session("bob") });
      yield* pass("1 second");
      expect(seen().huddles).toEqual([]);
      const [, reply, ...rest] = messagesIn(fake, groupId);
      expect(rest).toEqual([]);
      expect(reply!.pubkey).toBe(BOB);
      expect(reply!.content).toMatch(/^The huddle ended after 5 minutes\. .+ and .+ joined\.$/);
      expect(fake.events.filter((event) => event.kind === KIND.huddleSignal)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("becomes one huddle when two start at once", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup();
      const bob = yield* openComputer(fake, BOB_KEY);
      yield* bob.watch;
      yield* alice.watch;
      const [atAlice, atBob] = yield* Effect.all(
        [alice.join(joinInput(groupId, "alice")), bob.join(joinInput(groupId, "bob"))],
        { concurrency: 2 },
      );
      yield* pass("5 seconds");
      expect(atAlice.huddle()).toEqual(atBob.huddle());
      expect(atAlice.people()).toEqual(atBob.people());
      expect(atAlice.people()).toHaveLength(2);
      expect(messagesIn(fake, groupId)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a client's place for a moment, and drops one that vanished", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup();
      const bob = yield* openComputer(fake, BOB_KEY);
      const atAlice = yield* alice.join(joinInput(groupId, "alice"));
      const atBob = yield* bob.join(joinInput(groupId, "bob"));
      yield* pass("1 second");
      const both = [session("alice"), session("bob")];

      // Bob's client lost its connection and came back.
      yield* atBob.close;
      yield* pass("10 seconds");
      const again = yield* bob.join({
        ...joinInput(groupId, "bob", atBob.huddle()),
        joinedAt: NOW * 1_000 + 1_000,
      });
      yield* pass("20 seconds");
      expect(atAlice.people()).toEqual(both);
      expect(again.people()).toEqual(both);

      // This time it doesn't.
      yield* again.close;
      yield* pass("16 seconds");
      expect(atAlice.people()).toEqual([session("alice")]);

      yield* bob.join(joinInput(groupId, "bob-2", atAlice.huddle()));
      expect(atAlice.people()).toHaveLength(2);
      yield* bob.crash;
      yield* pass("20 seconds");
      expect(atAlice.people()).toHaveLength(2);
      yield* pass("15 seconds");
      expect(atAlice.people()).toEqual([session("alice")]);
    }).pipe(Effect.scoped),
  );

  it.effect("comes back to the same huddle after the server restarted", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup();
      const bob = yield* openComputer(fake, BOB_KEY);
      const atBob = yield* bob.join(joinInput(groupId, "bob"));
      const atAlice = yield* alice.join(joinInput(groupId, "alice"));
      yield* pass("3 seconds");
      const { huddle, joinedAt } = atAlice.events.findLast((event) => event._tag === "joined")!;
      yield* alice.crash;
      const restarted = yield* openComputer(fake, ALICE_KEY);
      const again = yield* restarted.join({ ...joinInput(groupId, "alice", huddle), joinedAt });
      yield* pass("1 second");
      expect(again.huddle()).toEqual(huddle);
      expect(again.people()).toEqual([session("bob"), session("alice")]);
      expect(atBob.people()).toEqual([session("bob"), session("alice")]);
      expect(messagesIn(fake, groupId)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a seventh person", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup();
      const seen = yield* alice.watch;
      const bob = yield* bobConnection(fake);
      const huddle = { huddleId: "huddle-1", startedAt: NOW * 1_000, startedBy: BOB };
      for (let i = 0; i < 6; i++)
        yield* bob.publish(
          buildNotice(
            { secretKey: BOB_KEY, groupId, huddleId: "huddle-1", nowMs: NOW * 1_000 },
            "join",
            {
              huddle,
              session: session(`bob-${i}`),
              joinedAt: NOW * 1_000,
              media: MEDIA,
              people: [],
            },
          ),
        );
      yield* pass("1 second");
      expect(seen().huddles[0]!.participants).toHaveLength(6);
      const refused = yield* alice.join(joinInput(groupId, "alice", huddle));
      expect(refused.error()).toContain("needs a media server");
      expect(seen().huddles[0]!.participants).toHaveLength(6);
    }).pipe(Effect.scoped),
  );

  it.effect("rings one member, and a declined ring stops on their other computer", () =>
    Effect.gen(function* () {
      const { fake, alice, groupId } = yield* setup({ laptops: true, carol: true });
      const bob = yield* openComputer(fake, BOB_KEY);
      const seen = yield* bob.watch;
      const atAlice = yield* alice.join(joinInput(groupId, "alice"));
      const ring = (people: string[]) =>
        alice.act({ _tag: "ring", sessionId: session("alice"), people });
      yield* ring([BOB]);
      yield* pass("1 second");
      expect(seen().rings).toMatchObject([{ groupId, from: ALICE }]);
      yield* bob.act({ _tag: "decline", groupId, huddleId: atAlice.huddle().huddleId });
      yield* pass("1 second");
      expect(seen().rings).toEqual([]);
      expect(atAlice.events).toContainEqual({ _tag: "declined", pubkey: BOB });

      yield* ring([BOB]);
      yield* pass("31 seconds");
      expect(seen().rings).toEqual([]);
      const outsider = yield* Effect.flip(ring([CAROL]));
      expect(outsider.detail).toContain("channel member");
    }).pipe(Effect.scoped),
  );

  it.effect("says so when the relay doesn't take huddles, and stops when the flag goes off", () =>
    Effect.gen(function* () {
      const old = yield* setup({ huddles: false });
      const seen = yield* old.alice.watch;
      const refused = yield* old.alice.join(joinInput(old.groupId, "alice"));
      expect(refused.error()).toBe("Huddles aren't available on this relay yet.");
      expect(seen()).toMatchObject({ isUnsupported: true, huddles: [] });
      expect(messagesIn(old.fake, old.groupId)).toEqual([]);

      const { alice, groupId } = yield* setup();
      const atAlice = yield* alice.join(joinInput(groupId, "alice"));
      yield* alice.settings.updateSettings({ pingFeatures: { huddles: false } });
      yield* pass("1 second");
      expect(atAlice.error()).toContain("Settings → Labs");
      expect((yield* alice.join(joinInput(groupId, "alice-2"))).error()).toContain("Labs");
    }).pipe(Effect.scoped),
  );
});
