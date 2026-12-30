import type {
  PingStateEntries,
  PingStateUpdate,
  PingLaterItem,
} from "@t3tools/contracts/pingState";
import type { MessagingConversationPrefs } from "./teamRelayMessagingActions.ts";
import { savedItem, setReminder } from "./pingLater.ts";
import { toWireDraft, wireDraftId } from "./pingDrafts.ts";
import type { PingDraft } from "./pingSidebar.ts";

export function phoneLaterImport(
  device: MessagingConversationPrefs,
  keys: ReadonlySet<string>,
  entries: PingStateEntries<"later">,
  now: number,
): PingStateUpdate {
  const items = new Map<string, PingLaterItem>();
  for (const item of device.savedMessages) {
    if (keys.has(item.conversationKey) && !Object.hasOwn(entries, item.messageId))
      items.set(item.messageId, savedItem(item));
  }
  for (const item of device.reminders) {
    if (
      item.remindAt <= now ||
      !keys.has(item.conversationKey) ||
      !item.conversationKey.startsWith("g:") ||
      Object.hasOwn(entries, item.messageId)
    )
      continue;
    items.set(
      item.messageId,
      setReminder(items.get(item.messageId) ?? savedItem({ ...item, savedAt: now }), item.remindAt),
    );
  }
  return {
    doc: "later",
    import: true,
    changes: Array.from(items, ([id, value]) => ({ id, value, expectedUpdatedAt: null })),
  };
}

export function phoneDraftImport(
  drafts: Iterable<[string, PingDraft]>,
  entries: PingStateEntries<"drafts">,
  now: number,
): PingStateUpdate {
  return {
    doc: "drafts",
    import: true,
    changes: Array.from(drafts).flatMap(([key, draft]) => {
      const id = wireDraftId(key);
      return key.startsWith("g:") && !Object.hasOwn(entries, id)
        ? [{ id, value: toWireDraft(draft, now), expectedUpdatedAt: null }]
        : [];
    }),
  };
}

// The OS already owns an imported alarm. A replay or a later edit of the same task isn't another delivery.
export function phoneReminderAlerts(
  entries: PingStateEntries<"later">,
  me: string,
  started: number,
  device: MessagingConversationPrefs,
  seen: ReadonlyMap<string, number>,
) {
  const alarms = new Map(device.reminders.map((item) => [item.messageId, item.remindAt]));
  return Object.values(entries).flatMap(({ id, value, updatedAt }) => {
    if (
      value?.state !== "in_progress" ||
      value.notifiedBy !== me ||
      value.remindAt === undefined ||
      updatedAt < started ||
      value.conversationKey?.startsWith("c:") ||
      alarms.get(id) === value.remindAt ||
      seen.get(id) === value.remindAt
    )
      return [];
    return [{ id, at: value.remindAt, value }];
  });
}

// Undefined means the snapshot is still loading. A synced deletion must never revive the phone's import source.
export function phoneDraftValue(remote: PingStateEntries<"drafts">[string] | null | undefined) {
  return remote === undefined ? undefined : (remote?.value ?? null);
}
