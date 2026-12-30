import { toWireDraft, wireDraftId } from "@t3tools/client-runtime/state/ping-drafts";
import { savedItem, setReminder } from "@t3tools/client-runtime/state/ping-later";
import type { PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import type {
  MessagingReminderItem,
  SavedMessagingItem,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type {
  PingLaterItem,
  PingStateChange,
  PingStateEntries,
} from "@t3tools/contracts/pingState";

/**
 * Combines phone-local saved messages and reminders into one-time `later` document import
 * changes. Skips any `messageId` already present (including tombstones) and excludes confidential
 * text and reminders.
 */
export function buildLaterImportChanges(
  entries: PingStateEntries<"later">,
  localSaved: ReadonlyArray<SavedMessagingItem>,
  localReminders: ReadonlyArray<MessagingReminderItem>,
): ReadonlyArray<PingStateChange<"later">> {
  const byId = new Map<string, PingLaterItem>();

  for (const saved of localSaved) {
    if (Object.hasOwn(entries, saved.messageId)) continue;
    byId.set(saved.messageId, savedItem(saved));
  }

  for (const reminder of localReminders) {
    if (Object.hasOwn(entries, reminder.messageId)) continue;
    const isConfidential = reminder.conversationKey.startsWith("c:");
    const base =
      byId.get(reminder.messageId) ??
      savedItem({
        messageId: reminder.messageId,
        conversationKey: reminder.conversationKey,
        author: reminder.author,
        excerpt: reminder.excerpt,
        savedAt: Math.min(reminder.remindAt, Date.now()),
      });
    // Confidential conversations never sync reminder text or scheduled reminder delivery.
    byId.set(
      reminder.messageId,
      isConfidential ? base : setReminder(base, reminder.remindAt),
    );
  }

  return Array.from(byId.entries(), ([id, value]) => ({
    id,
    value,
    expectedUpdatedAt: null,
  }));
}

/**
 * Converts local session drafts into one-time `drafts` document import changes.
 * Confidential drafts (`c:...`) always stay local on the phone and are never imported.
 */
export function buildDraftsImportChanges(
  entries: PingStateEntries<"drafts">,
  localDrafts: Iterable<readonly [string, PingDraft]>,
  now: number,
): ReadonlyArray<PingStateChange<"drafts">> {
  const changes: PingStateChange<"drafts">[] = [];
  for (const [key, draft] of localDrafts) {
    if (!key.startsWith("g:")) continue;
    if (!draft.text && draft.attachments.length === 0) continue;
    const id = wireDraftId(key);
    if (Object.hasOwn(entries, id)) continue;
    changes.push({
      id,
      value: toWireDraft(draft, now),
      expectedUpdatedAt: null,
    });
  }
  return changes;
}

export interface InAppPingAnnouncement {
  readonly key: string;
  readonly kind: "reminder" | "scheduled_failed";
  readonly text: string;
  readonly at: number;
}

/**
 * Selects newly due reminders and newly failed scheduled posts to announce in-app, skipping
 * entries older than `subscribedAt` and anything already recorded in `announced`.
 */
export function collectNewDueAnnouncements(input: {
  readonly me: string;
  readonly subscribedAt: number;
  readonly later: PingStateEntries<"later"> | null;
  readonly scheduled: PingStateEntries<"scheduled"> | null;
  readonly announced: Set<string>;
}): ReadonlyArray<InAppPingAnnouncement> {
  const next: InAppPingAnnouncement[] = [];

  if (input.later) {
    for (const { id, value, updatedAt } of Object.values(input.later)) {
      if (
        !value ||
        value.state !== "in_progress" ||
        value.remindAt === undefined ||
        value.notifiedBy !== input.me ||
        value.conversationKey?.startsWith("c:")
      ) {
        continue;
      }
      if (updatedAt < input.subscribedAt) continue;
      const key = `later:${id}:${value.remindAt}`;
      if (input.announced.has(key)) continue;
      input.announced.add(key);
      next.push({
        key,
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
      if (input.announced.has(key)) continue;
      input.announced.add(key);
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
