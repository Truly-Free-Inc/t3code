import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  ALICE,
  ALICE_KEY,
  ALICE_LAPTOP,
  ALICE_LAPTOP_KEY,
  BOB,
  BOB_KEY,
  bobConnection,
  makeFakeRelay,
  memorySecrets,
  NOW,
  RELAY_URL,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import { KIND, signEvent } from "../nostr.ts";
import * as PingState from "./PingState.ts";
import { changes, notification, read } from "./PingInbox.ts";

const setup = Effect.fnUntraced(function* (enabled = true) {
  const relay = yield* makeFakeRelay({ checkLevels: true, laptops: true, appData: true });
  const layer = PingState.layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provide(TeamRelay.layer),
    Layer.provide(
      Layer.mergeAll(
        relay.http,
        relay.socket,
        ServerSettings.ServerSettingsService.layerTest({
          teamRelayUrl: RELAY_URL,
          pingFeatures: { activity: enabled, threads: enabled },
        }),
        memorySecrets(new Map([["team-relay-nostr-key", ALICE_KEY]])),
      ),
    ),
  );
  const services = yield* Layer.build(layer);
  return {
    relay,
    chat: Context.get(services, TeamRelayChat.TeamRelayChat),
    state: Context.get(services, PingState.PingState),
  };
});

it.effect("rejects disabled inbox reads before opening a relay connection", () =>
  Effect.gen(function* () {
    const { relay, chat, state } = yield* setup(false);
    expect((yield* Effect.flip(read(chat, state, { view: "activity" }))).reason).toBe("disabled");
    expect(
      (yield* Effect.flip(Stream.runHead(changes(chat, state, { view: "threads" })))).reason,
    ).toBe("disabled");
    expect(relay.connectionAttempts()).toBe(0);
  }),
);

it.effect(
  "rebuilds from relay tags across keys, checks reaction targets and honors explicit choices",
  () =>
    Effect.gen(function* () {
      const { relay, chat, state } = yield* setup();
      const bob = yield* bobConnection(relay);
      const laptop = yield* bobConnection(relay, ALICE_LAPTOP_KEY);
      let at = NOW;
      const post = Effect.fnUntraced(function* (
        kind: number,
        content: string,
        tags: string[][] = [],
        mine = false,
        group = "general",
      ) {
        const event = signEvent(mine ? ALICE_LAPTOP_KEY : BOB_KEY, {
          kind,
          content,
          tags: [["h", group], ...tags],
          created_at: at++,
        });
        yield* (mine ? laptop : bob).publish(event);
        return event.id;
      });
      yield* post(KIND.groupCreate, "");
      const invite = yield* post(KIND.groupPutUser, "", [["p", ALICE]]);
      yield* post(KIND.groupCreate, "", [["p", ALICE]], false, "elsewhere");
      yield* post(KIND.groupPutUser, "", [["p", ALICE, "admin"]]);
      yield* post(KIND.groupPutUser, "", [["p", ALICE, "admin"]], false, "elsewhere");
      const root = yield* post(KIND.chat, "Mine", [], true);
      const tag = ["e", root, "", "root"];
      const reply = yield* post(KIND.chat, "Reply", [tag]);
      const reaction = yield* post(KIND.reaction, "!", [["e", root]]);
      yield* post(
        KIND.reaction,
        "!",
        [
          ["e", root],
          ["p", ALICE],
        ],
        true,
      );
      yield* post(KIND.reaction, "!", [
        ["e", reply],
        ["p", ALICE],
      ]);
      yield* post(
        KIND.reaction,
        "!",
        [
          ["e", root],
          ["p", ALICE],
        ],
        false,
        "elsewhere",
      );
      yield* post(KIND.chat, "Laptop", [tag, ["p", ALICE]], true);
      const mention = yield* post(KIND.chat, "For me", [["p", ALICE_LAPTOP]]);
      const followup = yield* post(KIND.chat, "Follow-up", [["e", mention, "", "root"]]);
      const other = yield* post(KIND.chat, "Other");
      const activity = yield* read(chat, state, { view: "activity" });
      expect(activity.activity.map((e) => e.id)).toEqual([
        followup,
        mention,
        reaction,
        reply,
        invite,
      ]);
      expect(activity.activity.find((e) => e.id === reaction)?.text).toBe("Mine");
      const readThreads = read(chat, state, { view: "threads" });
      expect((yield* readThreads).threads.map((t) => t.id).sort()).toEqual([root, mention].sort());
      yield* state.update({
        doc: "threads",
        changes: [
          { id: "general:" + root, value: { follow: false } },
          { id: "general:" + other, value: { follow: true } },
        ],
      });
      yield* post(KIND.chat, "Another reply", [tag]);
      expect((yield* readThreads).threads.map((t) => t.id).sort()).toEqual([other, mention].sort());
      const incoming = (rootId: string, inThread: boolean) =>
        notification(chat, state, {
          _tag: "incoming",
          key: "g:general",
          inThread,
          message: {
            id: reply,
            author: BOB,
            rootId,
            edited: false,
            attachments: [],
            content: "Reply",
            createdAt: at,
          },
        });
      expect(yield* incoming(root, true)).toMatchObject({ inThread: false });
      expect(yield* incoming(other, false)).toMatchObject({ inThread: true });
      expect(yield* incoming(mention, false)).toMatchObject({ inThread: true });
    }),
);

it.effect("refreshes an open inbox on a new mention without a channel page", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW * 1000);
    const { relay, chat, state } = yield* setup();
    const bob = yield* bobConnection(relay);
    yield* bob.publish(
      signEvent(BOB_KEY, {
        kind: KIND.groupCreate,
        content: "",
        tags: [
          ["h", "general"],
          ["p", ALICE],
        ],
        created_at: NOW,
      }),
    );
    const windows = yield* Queue.unbounded<readonly string[]>();
    // Drain the fake socket before advancing the batch timer and the projection afterwards.
    const drain = Effect.repeat(Effect.yieldNow, { times: 50 });
    const flush = drain.pipe(Effect.andThen(TestClock.adjust("2 seconds")), Effect.andThen(drain));
    yield* changes(chat, state, { view: "activity" }).pipe(
      Stream.runForEach(({ activity }) =>
        Queue.offer(
          windows,
          activity.map((item) => item.id),
        ),
      ),
      Effect.forkScoped,
    );
    yield* flush;
    expect(yield* Queue.clear(windows)).toEqual([[]]);
    const requested: unknown[] = [];
    relay.setRefuseQuery((filters) => {
      requested.push(...filters.map((f) => f.kinds));
      return null;
    });
    yield* bob.publish(
      signEvent(BOB_KEY, {
        kind: KIND.chat,
        content: "Unrelated",
        tags: [["h", "general"]],
        created_at: NOW + 1,
      }),
    );
    yield* flush;
    expect.soft(requested).toEqual([]);
    const message = signEvent(BOB_KEY, {
      kind: KIND.chat,
      content: "Hi",
      tags: [
        ["h", "general"],
        ["p", ALICE],
      ],
      created_at: NOW + 1,
    });
    yield* bob.publish(message);
    yield* flush;
    expect(yield* Queue.clear(windows)).toEqual([[message.id]]);
    expect(requested).not.toContainEqual([KIND.groupMembers]);
  }),
);

it.effect(
  "keeps a quiet thread after 100 posts and 100 replies elsewhere, including every saved follow",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW * 1000);
      const { relay, chat, state } = yield* setup();
      const bob = yield* bobConnection(relay);
      yield* bob.publish(
        signEvent(BOB_KEY, {
          kind: KIND.groupCreate,
          tags: [
            ["h", "general"],
            ["p", ALICE],
          ],
          content: "",
          created_at: NOW - 4000,
        }),
      );
      let at = NOW - 3000;
      const add = (text: string, root?: string, own = false) => {
        const event = signEvent(own ? ALICE_KEY : BOB_KEY, {
          kind: KIND.chat,
          content: text,
          created_at: at++,
          tags: [["h", "general"], ...(root ? [["e", root, "", "root"]] : [])],
        });
        relay.events.push(event);
        return event.id;
      };
      const quiet = add("quiet");
      add("joining", quiet, true);
      const saved = add("saved");
      yield* state.update({
        doc: "threads",
        changes: [{ id: "general:" + saved, value: { follow: true } }],
      });
      yield* TestClock.adjust("1 second");
      yield* state.update({
        doc: "threads",
        changes: Array.from({ length: 101 }, (_, i) => ({
          id: "general:" + i.toString(16).padStart(64, "0"),
          value: { follow: true },
        })),
      });
      for (let i = 0; i < 101; i++) add("post", undefined, true);
      const busy = add("busy", undefined, true);
      const answer = add("answer", quiet);
      for (let i = 0; i < 101; i++) add("reply", busy);
      const activity = yield* read(chat, state, { view: "activity" });
      expect.soft(activity.activity.some((a) => a.id === answer)).toBe(true);
      const { threads } = yield* read(chat, state, { view: "threads" });
      expect.soft(threads.map((t) => t.id)).toContain(saved);
      expect.soft(threads.find((t) => t.id === quiet)?.replies.map((r) => r.id)).toEqual([answer]);
      expect.soft(threads.find((t) => t.id === busy)?.replies.length).toBeLessThan(10);
      expect(threads.find((t) => t.id === busy)?.unreadCount).toBe(101);
    }),
);

it.effect("pages through a full relay response, keeps the last day and chunks root tags", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW * 1000);
    const { chat, state } = yield* setup();
    const person = yield* chat.personSession;
    const cutoff = NOW - 30 * 86400;
    const base = signEvent(ALICE_KEY, {
      kind: KIND.chat,
      created_at: cutoff,
      tags: [
        ["h", "general"],
        ["p", ALICE],
      ],
      content: "posted",
    });
    const posts = Array.from({ length: 5002 }, (_, index) => ({
      ...base,
      id: index.toString(16).padStart(64, "0"),
      created_at: cutoff + 5000 - index,
    }));
    const quiet = posts[5000]!;
    const answer = {
      ...base,
      pubkey: BOB,
      created_at: NOW,
      tags: [
        ["h", "general"],
        ["e", quiet.id, "", "root"],
      ],
    };
    const seen = new Set<string>();
    const connection: typeof person.connection = {
      ...person.connection,
      query: ([filter]) => {
        if (filter?.authors)
          return Effect.succeed(
            posts
              .filter(
                (p) =>
                  p.created_at >= Number(filter.since) &&
                  p.created_at <= Number(filter.until ?? NOW),
              )
              .slice(0, Number(filter.limit)),
          );
        const roots = filter?.["#e"];
        if (Array.isArray(roots)) {
          expect(roots.length).toBeLessThanOrEqual(500);
          for (const id of roots) seen.add(id);
          if (roots.includes(quiet.id)) return Effect.succeed([answer]);
        }
        return Effect.succeed([]);
      },
    };
    const session = {
      ...person,
      connection,
      membership: Effect.succeed({
        members: new Map([["general", base]]),
        shared: new Set<string>(),
      }),
    };
    const { threads } = yield* read({ personSession: Effect.succeed(session) }, state, {
      view: "threads",
    });
    expect(seen.size).toBe(5001);
    expect(threads.map((t) => t.id)).toEqual([quiet.id]);
    const hidden = {
      ...session,
      membership: Effect.succeed({
        members: new Map([["general", base]]),
        shared: new Set(["general"]),
      }),
    };
    expect(
      (yield* read({ personSession: Effect.succeed(hidden) }, state, { view: "threads" })).threads,
    ).toEqual([]);
  }),
);
