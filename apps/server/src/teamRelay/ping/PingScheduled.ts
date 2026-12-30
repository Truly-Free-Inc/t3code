import { type PingScheduledMessage, type PingStateUpdate } from "@t3tools/contracts/pingState";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { agentTag } from "../chatMessages.ts";
import { KIND, mentionTags, signEvent, threadReplyTags } from "../nostr.ts";
import type { PersonSession } from "../TeamRelayChat.ts";
import { groupMentionTags } from "./pingMentions.ts";
import { typedEntries, type PingStore } from "./pingStore.ts";

const conflict = () =>
  new TeamRelayError({
    reason: "conflict",
    detail:
      "The scheduled message changed or is already sending. Check its status on the sending computer.",
  });

const HISTORY_MS = 24 * 60 * 60 * 1000;

const scheduled = (store: PingStore) => {
  const doc = typedEntries("scheduled", store.entries("scheduled"));
  return doc.doc === "scheduled" ? doc.entries : [];
};

export const hasScheduled = (store: PingStore) =>
  scheduled(store).some(
    ({ value }) => value?.state === "pending" && !value.paused && value.hostKey === store.me,
  );

// A compare-and-set only protects edits on the sending computer. Other computers can read them.
export function checkSchedule(
  store: PingStore,
  input: Extract<PingStateUpdate, { doc: "scheduled" }>,
) {
  const entries = new Map(scheduled(store).map((entry) => [entry.id, entry]));
  for (const { id, value, expectedUpdatedAt } of input.changes) {
    const held = entries.get(id)?.value;
    if (
      input.import ||
      expectedUpdatedAt === undefined ||
      (held &&
        (value
          ? held.hostKey !== store.me ||
            held.state === "sent" ||
            (held.state === "pending" && held.eventId)
          : held.state === "pending" &&
            (held.hostKey === store.me ? held.eventId : store.keys().includes(held.hostKey))))
    )
      return conflict();
    if (
      value &&
      (value.hostKey !== store.me ||
        value.eventId ||
        value.state !== "pending" ||
        (!value.content.trim() && !value.attachments.length) ||
        (!value.rootId && (value.replyTo || value.alsoToChannel)))
    ) {
      return new TeamRelayError({
        reason: "refused",
        detail: "Choose a message and a valid destination on this computer.",
      });
    }
  }
}

const eventFor = (
  person: Pick<PersonSession, "me" | "secretKey" | "connection">,
  id: string,
  message: PingScheduledMessage,
  at: number,
) =>
  signEvent(person.secretKey, {
    kind: KIND.chat,
    created_at: Math.floor(at / 1000),
    content: message.content,
    tags: [
      ["h", message.groupId],
      // Two identical messages scheduled for one second are still two distinct posts.
      ["t3_scheduled", id],
      ...(id.startsWith("agent:") ? [agentTag({ environmentId: "", threadId: "" })] : []),
      ...(message.rootId ? threadReplyTags({ ...message, rootId: message.rootId }) : []),
      ...mentionTags(message.mentions ?? []),
      ...groupMentionTags(message.groupMention, []),
      ...message.attachments.map((a) => [
        "imeta",
        `x ${a.sha256}`,
        `m ${a.mime}`,
        `size ${a.size}`,
        `name ${a.name}`,
      ]),
    ],
  });

/** One pass of PingState's existing loop. A conflict wakes it to read the winner again. */
export const sendDue = Effect.fn("PingScheduled.sendDue")(function* (
  store: PingStore,
  person: Pick<PersonSession, "me" | "secretKey" | "connection">,
  mentions: boolean,
) {
  let next = Number.POSITIVE_INFINITY;
  let retry: TeamRelayError | undefined;
  const now = yield* Clock.currentTimeMillis;
  for (const { id, value, updatedAt } of scheduled(store)) {
    if (!value) continue;
    if (value.state === "sent") {
      const expires = updatedAt + HISTORY_MS;
      if (expires > now) next = Math.min(next, expires);
      else
        yield* store
          .update({
            doc: "scheduled",
            changes: [{ id, value: null, expectedUpdatedAt: updatedAt }],
          })
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                retry = error;
              }),
            ),
          );
      continue;
    }
    if (value.hostKey !== person.me || value.state !== "pending" || value.paused) continue;
    if (value.sendAt > now) {
      next = Math.min(next, value.sendAt);
      continue;
    }
    const deliver = Effect.gen(function* () {
      // The claim stamp is also the exact signing time. After a lost acknowledgement or a restart
      // we can recreate the very same event. The relay acknowledges duplicate ids as success.
      const at = value.eventId ? updatedAt : Math.max(now, updatedAt + 1);
      const event = eventFor(person, id, value, at);
      const save = (message: PingScheduledMessage, expectedUpdatedAt: number, claimTime?: number) =>
        store.update(
          { doc: "scheduled", changes: [{ id, value: message, expectedUpdatedAt }] },
          claimTime,
        );
      const fail = (reason: string, stamp: number) => {
        const failed = { ...value, state: "failed" as const };
        return save({ ...failed, error: reason }, stamp).pipe(
          Effect.catchIf(
            (e) => e.reason === "too-large",
            () => save({ ...failed, error: "No room to send." }, stamp),
          ),
          // A legacy bucket may have no free bytes. "failed" alone is shorter than "pending".
          Effect.catchIf(
            (e) => e.reason === "too-large",
            () => save(failed, stamp),
          ),
        );
      };
      if (!value.eventId) {
        const claimed = yield* save({ ...value, eventId: event.id }, updatedAt, at).pipe(
          Effect.as(true),
          Effect.catchIf(
            (e) => e.reason === "too-large",
            () => fail("No room to send.", updatedAt).pipe(Effect.as(false)),
          ),
        );
        if (!claimed) return;
      }
      const outsideChannel =
        value.groupMention &&
        mentions &&
        (yield* person.connection.query([
          { kinds: [KIND.groupMetadata], "#d": [value.groupId] },
          { kinds: [KIND.threadGrant], "#h": [value.groupId], "#p": [person.me] },
        ])).some(
          ({ kind, tags }) => kind === KIND.threadGrant || tags.some(([name]) => name === "dm"),
        );
      const rejected =
        value.eventId && event.id !== value.eventId
          ? "The original scheduled event could not be recovered."
          : value.groupMention && !mentions
            ? "Group mentions are turned off on this computer."
            : outsideChannel
              ? "You can mention everyone or a group only in a channel."
              : yield* person.connection.publish(event).pipe(
                  Effect.as(undefined),
                  // A connection loss does not say whether the relay received the event.
                  Effect.catchIf(
                    (e) => e.reason === "refused",
                    (e) => Effect.succeed(e.detail),
                  ),
                );
      if (rejected !== undefined) yield* fail(rejected, at);
      else {
        yield* save({ ...value, eventId: event.id, state: "sent" }, at);
        next = Math.min(next, at + HISTORY_MS);
      }
    });
    yield* deliver.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          retry = error;
        }),
      ),
    );
  }
  // Let the existing connection backoff retry after every independent item had its turn.
  if (retry) return yield* retry;
  return next;
});
