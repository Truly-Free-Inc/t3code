import { describe, expect, it } from "@effect/vitest";
import { PING_PINS_MAX_COUNT } from "@t3tools/contracts/pingFiles";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import {
  ALICE,
  ALICE_KEY,
  BOB_KEY,
  makeFakeRelay,
  memorySecrets,
  NOW,
  RELAY_URL,
  type FakeRelay,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { channelPinsTags, KIND, signEvent, type NostrEvent } from "../nostr.ts";
import type { RelayConnection } from "../relayConnection.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import * as PingPins from "./PingPins.ts";
import {
  applyPinChange,
  isNewerListRefusal,
  newestPinEvent,
  nextPinCreatedAt,
  pinIdsFromEvent,
  publishChannelPin,
} from "./PingPinsLogic.ts";

const makeStubConnection = (options: {
  readonly stored: Array<NostrEvent>;
  readonly onPublish: (event: NostrEvent, attempt: number) => Effect.Effect<void, TeamRelayError>;
}): RelayConnection => {
  let attempts = 0;
  return {
    pubkey: ALICE,
    closed: Effect.never,
    query: () => Effect.succeed([...options.stored]),
    publish: (event) => options.onPublish(event, ++attempts),
    subscribe: () => Effect.void,
  };
};

const openPins = (fake: FakeRelay, filesEnabled: boolean) => {
  const files = new Map<string, Uint8Array>([["team-relay-nostr-key", ALICE_KEY]]);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    ServerSettings.ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      pingFeatures: { files: filesEnabled },
    }),
    memorySecrets(files),
  );
  return PingPins.layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provide(TeamRelay.layer),
    Layer.provideMerge(base),
    Layer.fresh,
    Layer.build,
    Effect.map((context) => ({
      pins: Context.get(context, PingPins.PingPins),
      chat: Context.get(context, TeamRelayChat.TeamRelayChat),
    })),
  );
};

describe("PingPinsLogic", () => {
  const M1 = "1".repeat(64);
  const M2 = "2".repeat(64);

  it("picks the single newest kind 39010 event across all authors and enforces the 100-pin cap", () => {
    const older = signEvent(ALICE_KEY, {
      kind: KIND.groupPins,
      created_at: 100,
      tags: channelPinsTags({ groupId: "general", pins: [M1] }),
      content: "",
    });
    const newer = signEvent(BOB_KEY, {
      kind: KIND.groupPins,
      created_at: 105,
      tags: channelPinsTags({ groupId: "general", pins: [M2, M1] }),
      content: "",
    });
    expect(newestPinEvent([older, newer], "general")?.id).toBe(newer.id);
    expect(pinIdsFromEvent(newer)).toEqual([M2, M1]);
    expect(nextPinCreatedAt(100, newer)).toBe(106);
    expect(nextPinCreatedAt(120, newer)).toBe(120);

    const full = Array.from({ length: PING_PINS_MAX_COUNT }, (_, i) =>
      i.toString(16).padStart(64, "0"),
    );
    const overCap = applyPinChange(full, "f".repeat(64), true);
    expect(overCap.ok).toBe(false);
    // Re-pinning an existing id or unpinning at the cap still succeeds.
    expect(applyPinChange(full, full[5]!, true)).toMatchObject({ ok: true });
    expect(applyPinChange(full, full[5]!, false)).toMatchObject({ ok: true });
  });

  it.effect("retries once on an invalid newer-list refusal after re-reading the live list", () =>
    Effect.gen(function* () {
      const stored: Array<NostrEvent> = [
        signEvent(ALICE_KEY, {
          kind: KIND.groupPins,
          created_at: 100,
          tags: channelPinsTags({ groupId: "general", pins: [M1] }),
          content: "",
        }),
      ];
      const bobConcurrent = signEvent(BOB_KEY, {
        kind: KIND.groupPins,
        created_at: 110,
        tags: channelPinsTags({ groupId: "general", pins: [M2, M1] }),
        content: "",
      });
      const published: Array<NostrEvent> = [];
      const connection = makeStubConnection({
        stored,
        onPublish: (event, attempt) => {
          published.push(event);
          if (attempt === 1) {
            stored.push(bobConcurrent);
            return Effect.fail(
              new TeamRelayError({
                reason: "refused",
                detail: "invalid: a newer pin list already exists",
              }),
            );
          }
          stored.push(event);
          return Effect.void;
        },
      });
      const M3 = "3".repeat(64);
      const result = yield* publishChannelPin({
        connection,
        secretKey: ALICE_KEY,
        groupId: "general",
        eventId: M3,
        pinned: true,
        nowSeconds: Effect.succeed(105),
      });

      expect(published).toHaveLength(2);
      expect(published[1]!.created_at).toBe(111);
      expect(result.pins).toEqual([M3, M2, M1]);
    }),
  );

  it.effect(
    "surfaces relay refusal plainly when kind 39010 is not accepted and never retries non-newer refusals",
    () =>
      Effect.gen(function* () {
        let attempts = 0;
        const connection = makeStubConnection({
          stored: [],
          onPublish: () => {
            attempts += 1;
            return Effect.fail(
              new TeamRelayError({
                reason: "refused",
                detail: "restricted: kind 39010 is not accepted",
              }),
            );
          },
        });
        const exit = yield* Effect.exit(
          publishChannelPin({
            connection,
            secretKey: ALICE_KEY,
            groupId: "general",
            eventId: M1,
            pinned: true,
            nowSeconds: Effect.succeed(100),
          }),
        );
        expect(attempts).toBe(1);
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const error = exit.cause.reasons[0]?._tag === "Fail" ? exit.cause.reasons[0].error : null;
          expect(error).toBeInstanceOf(TeamRelayError);
          expect(isNewerListRefusal(error as TeamRelayError)).toBe(false);
          expect((error as TeamRelayError).detail).toContain("39010");
        }
      }),
  );
});

describe("PingPins service", () => {
  it.effect("refuses calls while pingFeatures.files is off", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeRelay({ checkLevels: true });
      const { pins } = yield* openPins(fake, false);
      const listExit = yield* Effect.exit(pins.list({ groupId: "general" }));
      const setExit = yield* Effect.exit(
        pins.set({ groupId: "general", eventId: "a".repeat(64), pinned: true }),
      );
      expect(Exit.isFailure(listExit)).toBe(true);
      expect(Exit.isFailure(setExit)).toBe(true);
      if (Exit.isFailure(listExit) && listExit.cause.reasons[0]?._tag === "Fail") {
        expect(listExit.cause.reasons[0].error.reason).toBe("disabled");
      }
    }),
  );

  it.effect("lists loaded pins in newest-pin-first order and hides purged or deleted ids", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeRelay({ checkLevels: true });
      const { pins, chat } = yield* openPins(fake, true);
      const { groupId } = yield* chat.act({
        _tag: "createChannel",
        name: "general",
        private: false,
      });
      yield* fake.addMember(groupId!, "bob");
      const m1 = signEvent(ALICE_KEY, {
        kind: KIND.chat,
        created_at: NOW,
        tags: [["h", groupId!]],
        content: "First pinned",
      });
      const m2 = signEvent(BOB_KEY, {
        kind: KIND.chat,
        created_at: NOW + 1,
        tags: [["h", groupId!]],
        content: "Second pinned",
      });
      const purgedId = "9".repeat(64);
      const pinList = signEvent(ALICE_KEY, {
        kind: KIND.groupPins,
        created_at: NOW + 5,
        tags: channelPinsTags({ groupId: groupId!, pins: [m2.id, purgedId, m1.id] }),
        content: "",
      });
      fake.events.push(m1, m2, pinList);

      const result = yield* pins.list({ groupId: groupId! });
      expect(result.pins).toEqual([m2.id, m1.id]);
      expect(result.messages.map((m) => m.content)).toEqual(["Second pinned", "First pinned"]);
      expect(result.messages.every((m) => m.pinned === true)).toBe(true);
    }),
  );
});
