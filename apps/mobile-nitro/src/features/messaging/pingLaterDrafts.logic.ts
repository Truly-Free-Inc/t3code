import { toWireDraft, wireDraftId } from "@t3tools/client-runtime/state/ping-drafts";
import {
  phoneDraftImport,
  phoneDraftValue,
  phoneLaterImport,
} from "@t3tools/client-runtime/state/ping-mobile-messages";
import type { PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import { isTeamRelayError } from "@t3tools/client-runtime/state/team-relay";
import type {
  PingDraft as StoredDraft,
  PingLaterItem,
  PingStateEntries,
} from "@t3tools/contracts/pingState";

export { phoneDraftImport, phoneDraftValue, phoneLaterImport };

/** Maps a failed `updatePingState` draft save into the draft queue's outcome (`false` keeps it queued). */
export function classifyDraftSaveFailure(error: unknown): "conflict" | "too-large" | false {
  return isTeamRelayError(error) && (error.reason === "conflict" || error.reason === "too-large")
    ? error.reason
    : false;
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
 * Reconciles local `g:` drafts against the actual post-import `serverEntries` snapshot:
 * deletes only confirmed matches, surfacing differing/tombstoned/lost drafts as conflicts.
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
 * preserves later typing/attachments (B4) and hidden synced attachments when Files is off (B9).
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
 * Selects newly due reminders (`notifiedBy === me`) and newly failed scheduled posts to announce
 * in-app. Never suppresses reminders for OS alarms since Nitro schedules none for Ping (B7).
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
