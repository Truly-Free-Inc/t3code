import { expect, it } from "@effect/vitest";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  ALICE,
  ALICE_KEY,
  bobConnection,
  makeFakeRelay,
  memorySecrets,
  NOW,
  RELAY_URL,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import { openPingStore } from "./pingStore.ts";
import { checkSchedule, sendDue } from "./PingScheduled.ts";

it.effect(
  "persists the claim before publishing and retries exactly that event after a lost receipt and restart",
  () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeRelay({ checkLevels: true });
      const connection = yield* bobConnection(fake, ALICE_KEY);
      const open = openPingStore({
        url: RELAY_URL,
        me: ALICE,
        personId: "alice",
        publishChange: () => Effect.void,
      }).pipe(
        Effect.provide(memorySecrets(new Map())),
        Effect.map((store) => store!),
      );
      const store = yield* open;
      const sendAt = NOW * 1000;
      yield* TestClock.setTime(sendAt);
      const id = "test";
      const value = {
        groupId: "general",
        state: "pending",
        content: "hello",
        attachments: [],
        hostKey: ALICE,
        sendAt,
      } as const;
      yield* store.update({ doc: "scheduled", changes: [{ id, value, expectedUpdatedAt: null }] });
      const published: string[] = [];
      const person: Parameters<typeof sendDue>[1] = {
        me: ALICE,
        secretKey: ALICE_KEY,
        connection: {
          ...connection,
          publish: (event) =>
            Effect.gen(function* () {
              const saved = (yield* open).entries("scheduled").get(id)!;
              expect(saved.value).toMatchObject({ eventId: event.id, state: "pending" });
              expect(
                checkSchedule(store, {
                  doc: "scheduled",
                  changes: [{ id, value: null, expectedUpdatedAt: saved.updatedAt }],
                })?.reason,
              ).toBe("conflict");
              published.push(event.id);
              if (published.length === 1)
                return yield* new TeamRelayError({
                  reason: "unreachable",
                  detail: "Lost acknowledgement",
                });
            }),
        },
      };
      expect((yield* Effect.flip(sendDue(store, person, true))).reason).toBe("unreachable");
      yield* TestClock.adjust("2 minutes");
      const restarted = yield* open;
      yield* sendDue(restarted, person, true);
      yield* sendDue(restarted, person, true);
      expect(published).toEqual([published[0], published[0]]);
      expect(restarted.entries("scheduled").get(id)?.updatedAt).toBe(sendAt + 120000);
      expect(restarted.entries("scheduled").get(id)?.value).toMatchObject({
        eventId: published[0],
        state: "sent",
      });
    }),
);
