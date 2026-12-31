import {
  phoneDraftImport,
  phoneDraftValue,
  phoneLaterImport,
} from "@t3tools/client-runtime/state/ping-mobile-messages";
import type { PingLaterItem, PingStateEntries } from "@t3tools/contracts/pingState";

export { phoneDraftImport, phoneDraftValue, phoneLaterImport };

export interface InAppPingAnnouncement {
  readonly key: string;
  readonly kind: "reminder" | "scheduled_failed";
  readonly text: string;
  readonly at: number;
}

/**
 * Selects newly due reminders (`notifiedBy === me`) and newly failed scheduled posts to announce
 * in-app, skipping entries older than `subscribedAt`, confidential items, and anything already
 * recorded in `seenReminders` / `announcedScheduled`.
 */
export function collectNewDueAnnouncements(input: {
  readonly me: string;
  readonly subscribedAt: number;
  readonly later: PingStateEntries<"later"> | null;
  readonly scheduled: PingStateEntries<"scheduled"> | null;
  readonly seenReminders: Map<string, number>;
  readonly announcedScheduled: Set<string>;
}): ReadonlyArray<InAppPingAnnouncement> {
  const next: InAppPingAnnouncement[] = [];

  if (input.later) {
    for (const { id, value, updatedAt } of Object.values(input.later)) {
      if (
        !value ||
        value.state !== "in_progress" ||
        value.notifiedBy !== input.me ||
        value.remindAt === undefined ||
        updatedAt < input.subscribedAt ||
        value.conversationKey?.startsWith("c:") ||
        input.seenReminders.get(id) === value.remindAt
      ) {
        continue;
      }
      input.seenReminders.set(id, value.remindAt);
      next.push({
        key: `later:${id}:${value.remindAt}`,
        kind: "reminder",
        text: value.text ?? "",
        at: value.remindAt,
      });
    }
  }

  if (input.scheduled) {
    for (const { id, value, updatedAt } of Object.values(input.scheduled)) {
      if (!value || value.state !== "failed" || value.hostKey !== input.me) continue;
      if (updatedAt < input.subscribedAt) continue;
      const key = `scheduled:${id}:${updatedAt}`;
      if (input.announcedScheduled.has(key)) continue;
      input.announcedScheduled.add(key);
      next.push({
        key,
        kind: "scheduled_failed",
        text: value.error ?? "",
        at: updatedAt,
      });
    }
  }

  return next;
}

/** Due in-progress non-confidential reminders in `later` as of `now`, newest first. */
export function dueLaterReminders(
  entries: PingStateEntries<"later"> | null,
  now: number,
): ReadonlyArray<{ readonly id: string; readonly item: PingLaterItem }> {
  if (!entries) return [];
  return Object.values(entries)
    .flatMap(({ id, value }) =>
      value &&
      value.state === "in_progress" &&
      value.remindAt !== undefined &&
      value.remindAt <= now &&
      !value.conversationKey?.startsWith("c:")
        ? [{ id, item: value }]
        : [],
    )
    .sort((a, b) => (b.item.remindAt ?? 0) - (a.item.remindAt ?? 0));
}
