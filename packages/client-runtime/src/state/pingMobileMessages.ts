import type {
  PingStateEntries,
  PingStateChange,
  PingDraft as WireDraft,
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
) {
  const items = new Map<string, PingLaterItem>();
  for (const item of device.savedMessages) {
    if (keys.has(item.conversationKey) && !Object.hasOwn(entries, item.messageId))
      items.set(item.messageId, savedItem(item));
  }
  const changes: PingStateChange<"later">[] = [];
  const imported: [string, number][] = [];
  for (const item of device.reminders) {
    if (
      item.remindAt <= now ||
      !keys.has(item.conversationKey) ||
      !item.conversationKey.startsWith("g:")
    )
      continue;
    const id = item.messageId;
    const entry = entries[id];
    if (entry) {
      if (
        !entry.value ||
        entry.value.conversationKey !== item.conversationKey ||
        entry.value.remindAt !== undefined
      )
        continue;
      changes.push({
        id,
        expectedUpdatedAt: entry.updatedAt,
        value: setReminder(entry.value, item.remindAt),
      });
      imported.push([id, item.remindAt]);
      continue;
    }
    imported.push([id, item.remindAt]);
    items.set(
      item.messageId,
      setReminder(items.get(item.messageId) ?? savedItem({ ...item, savedAt: now }), item.remindAt),
    );
  }
  return {
    imported,
    reminders: { doc: "later" as const, changes },
    input: {
      doc: "later" as const,
      import: true as const,
      changes: Array.from(items, ([id, value]) => ({ id, value, expectedUpdatedAt: null })),
    },
  };
}

export function phoneDraftImport(
  drafts: Iterable<[string, PingDraft]>,
  entries: PingStateEntries<"drafts">,
  now: number,
) {
  const changes: PingStateChange<"drafts">[] = [];
  const conflicts: { id: string; value: WireDraft }[] = [];
  for (const [key, draft] of drafts) {
    if (!key.startsWith("g:")) continue;
    const id = wireDraftId(key);
    const value = toWireDraft(draft, now);
    const entry = entries[id];
    if (!entry) changes.push({ id, value, expectedUpdatedAt: null });
    else if (entry.value?.text !== value.text || value.attachments.length)
      conflicts.push({ id, value });
  }
  return { input: { doc: "drafts" as const, import: true as const, changes }, conflicts };
}

export function phoneReminderAlerts(entries: PingStateEntries<"later">, now: number) {
  return Object.values(entries)
    .flatMap(({ id, value }) =>
      value?.state === "in_progress" &&
      !value.notifiedBy &&
      value.remindAt !== undefined &&
      value.remindAt > now &&
      !value.conversationKey?.startsWith("c:")
        ? [{ id, at: value.remindAt, text: value.text, conversationKey: value.conversationKey }]
        : [],
    )
    .sort((a, b) => a.at - b.at);
}

// A missing snapshot means offline. Only an explicit switch-off restores the original phone alarms.
export function phoneAlarmPlan(
  scope: string,
  entries: PingStateEntries<"later"> | "off" | null,
  device: MessagingConversationPrefs,
  imported: ReadonlyMap<string, number>,
  pending: ReadonlySet<string>,
  now: number,
  limit: number,
) {
  const prefix = "ping-later:" + scope + ":";
  const cancel = new Set<string>();
  const keep = new Set<string>();
  const upcoming = entries && entries !== "off" ? phoneReminderAlerts(entries, now) : [];
  const local = new Map<string, number>();
  for (const alarm of device.reminders) {
    const { messageId: id, remindAt: at, conversationKey } = alarm;
    if (at <= now || !conversationKey.startsWith("g:")) continue;
    const identifier = "messaging-reminder:" + id;
    if (pending.has(identifier)) local.set(id, at);
    if (imported.get(id) !== at || !entries) continue;
    if (entries === "off") {
      if (!pending.has(identifier)) upcoming.push({ id, at, conversationKey, text: alarm.excerpt });
    } else {
      const entry = entries[id];
      if (
        entry &&
        (entry.value?.state !== "in_progress" || entry.value.remindAt !== at) &&
        pending.has(identifier)
      )
        cancel.add(identifier);
    }
  }
  let slots = limit;
  for (const id of pending) {
    if (id.startsWith("ping-later:")) {
      if (entries || !id.startsWith(prefix)) cancel.add(id);
    } else if (!cancel.has(id)) slots--;
  }
  const schedule = upcoming
    .sort((a, b) => a.at - b.at)
    .flatMap((alarm) => {
      if (local.get(alarm.id) === alarm.at || slots <= 0) return [];
      const identifier =
        entries === "off" ? "messaging-reminder:" + alarm.id : prefix + alarm.id + ":" + alarm.at;
      if (keep.has(identifier)) return [];
      keep.add(identifier);
      slots--;
      cancel.delete(identifier);
      return pending.has(identifier) ? [] : [{ ...alarm, identifier }];
    });
  return { schedule, cancel: Array.from(cancel) };
}

// Undefined means the snapshot is still loading. A synced deletion must never revive the phone's import source.
export function phoneDraftValue(remote: PingStateEntries<"drafts">[string] | null | undefined) {
  return remote === undefined ? undefined : (remote?.value ?? null);
}
