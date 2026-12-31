import { toWireDraft, wireDraftId } from "@t3tools/client-runtime/state/ping-drafts";
import { setReminder } from "@t3tools/client-runtime/state/ping-later";
import type { PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  EMPTY_MESSAGING_PREFS,
  type MessagingConversationPrefs,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type {
  PingDraft as StoredDraft,
  PingLaterItem,
  PingStateChange,
  PingStateEntries,
} from "@t3tools/contracts/pingState";
import {
  phoneDraftImport,
  phoneDraftValue,
  phoneLaterImport,
  phoneReminderAlerts,
} from "../../../../../packages/client-runtime/src/state/pingMobileMessages.ts";

export { phoneDraftImport, phoneDraftValue, phoneLaterImport, phoneReminderAlerts };

/**
 * Finds phone-local upcoming reminders whose message already exists in `later` WITHOUT a reminder
 * time, so a normal update adds the phone's `remindAt` instead of losing the reminder on import.
 */
export function laterReminderUpgradeChanges(
  device: MessagingConversationPrefs,
  keys: ReadonlySet<string>,
  entries: PingStateEntries<"later">,
  now: number,
): ReadonlyArray<PingStateChange<"later">> {
  const changes: PingStateChange<"later">[] = [];
  for (const item of device.reminders) {
    if (
      item.remindAt <= now ||
      !keys.has(item.conversationKey) ||
      !item.conversationKey.startsWith("g:")
    ) {
      continue;
    }
    const existing = entries[item.messageId];
    if (!existing?.value || existing.value.remindAt !== undefined) continue;
    changes.push({
      id: item.messageId,
      value: setReminder(existing.value, item.remindAt),
      expectedUpdatedAt: existing.updatedAt,
    });
  }
  return changes;
}

export interface SkippedDraftConflict {
  readonly key: string;
  readonly id: string;
  readonly wire: StoredDraft;
}

function sameDraftContent(local: StoredDraft, remote: StoredDraft): boolean {
  if (local.text !== remote.text) return false;
  if (local.attachments.length !== remote.attachments.length) return false;
  return local.attachments.every(
    (attachment, index) => attachment.sha256 === remote.attachments[index]?.sha256,
  );
}

/**
 * Identifies local `g:` drafts whose synced entry in `entries` is missing/tombstoned or holds
 * different content, so they enter the "Keep mine / Use synced draft" choice instead of being lost.
 */
export function skippedDraftConflicts(
  localDrafts: Iterable<readonly [string, PingDraft]>,
  entries: PingStateEntries<"drafts">,
  now: number,
): ReadonlyArray<SkippedDraftConflict> {
  const conflicts: SkippedDraftConflict[] = [];
  for (const [key, draft] of localDrafts) {
    if (!key.startsWith("g:")) continue;
    if (!draft.text && draft.attachments.length === 0) continue;
    const id = wireDraftId(key);
    if (!Object.hasOwn(entries, id)) continue;
    const existing = entries[id]?.value ?? null;
    const wire = toWireDraft(draft, now);
    if (existing === null || !sameDraftContent(wire, existing)) {
      conflicts.push({ key, id, wire });
    }
  }
  return conflicts;
}

/**
 * Reconciles local `g:` drafts against the actual post-import `serverEntries` snapshot:
 * - Only keys whose exact text and attachments are confirmed in `serverEntries` go into `confirmedKeys`.
 * - Any local draft that differs from `serverEntries` (including tombstoned/removed entries or an
 *   import that lost to a newer concurrent entry) is returned in `conflicts`.
 */
export function reconcileLocalDraftsAfterImport(
  localDrafts: Iterable<readonly [string, PingDraft]>,
  serverEntries: PingStateEntries<"drafts">,
  now: number,
): {
  readonly confirmedKeys: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<SkippedDraftConflict>;
} {
  const confirmedKeys: string[] = [];
  const conflicts: SkippedDraftConflict[] = [];
  for (const [key, draft] of localDrafts) {
    if (!key.startsWith("g:")) continue;
    if (!draft.text && draft.attachments.length === 0) {
      confirmedKeys.push(key);
      continue;
    }
    const id = wireDraftId(key);
    const wire = toWireDraft(draft, now);
    const remote = serverEntries[id]?.value ?? null;
    if (remote !== null && sameDraftContent(wire, remote)) {
      confirmedKeys.push(key);
    } else {
      conflicts.push({ key, id, wire });
    }
  }
  return { confirmedKeys, conflicts };
}

/**
 * Clears only the submitted portion of a draft after Send or Schedule succeeds:
 * - Preserves any new text typed while the request was in flight (B4).
 * - Preserves newly uploaded attachments and any hidden synced attachments when `files` is off (B9).
 */
export function clearSubmittedDraft(
  current: PingDraft,
  submitted: {
    readonly text: string;
    readonly attachmentShas: ReadonlySet<string>;
    readonly clearAttachments: boolean;
  },
): Partial<PingDraft> {
  const textUnchanged = current.text === submitted.text;
  const remainingAttachments = submitted.clearAttachments
    ? current.attachments.filter((attachment) => !submitted.attachmentShas.has(attachment.sha256))
    : current.attachments;
  return {
    ...(textUnchanged ? { text: "", picked: [], alsoToChannel: undefined } : {}),
    attachments: remainingAttachments,
  };
}

export interface InAppPingAnnouncement {
  readonly key: string;
  readonly kind: "reminder" | "scheduled_failed";
  readonly text: string;
  readonly at: number;
}

/**
 * Selects newly due reminders (via shared `phoneReminderAlerts`, passing no OS alarms since Nitro
 * does not schedule Ping OS alarms) and newly failed scheduled posts to announce in-app.
 */
export function collectNewDueAnnouncements(input: {
  readonly me: string;
  readonly subscribedAt: number;
  readonly device: MessagingConversationPrefs;
  readonly later: PingStateEntries<"later"> | null;
  readonly scheduled: PingStateEntries<"scheduled"> | null;
  readonly seenReminders: Map<string, number>;
  readonly announcedScheduled: Set<string>;
}): ReadonlyArray<InAppPingAnnouncement> {
  const next: InAppPingAnnouncement[] = [];

  if (input.later) {
    // Nitro schedules no OS alarms for Ping reminders, so pass EMPTY_MESSAGING_PREFS (no held alarms).
    const due = phoneReminderAlerts(
      input.later,
      input.me,
      input.subscribedAt,
      EMPTY_MESSAGING_PREFS,
      input.seenReminders,
    );
    for (const { id, at, value } of due) {
      input.seenReminders.set(id, at);
      next.push({
        key: `later:${id}:${at}`,
        kind: "reminder",
        text: value.text ?? "",
        at,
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
