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
  }),
);
