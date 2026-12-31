import type {
  PingStateEntries,
  PingStateChange,
  PingDraft as WireDraft,
  PingLaterItem,
} from "@t3tools/contracts/pingState";
import type { MessagingConversationPrefs } from "./teamRelayMessagingActions.ts";
import { savedItem, setReminder } from "./pingLater.ts";
import { currentDrafts, toWireDraft, wireDraftId } from "./pingDrafts.ts";
import type { PingDraft } from "./pingSidebar.ts";

export function phoneLaterImport(
  device: MessagingConversationPrefs,
  keys: ReadonlySet<string>,
  entries: PingStateEntries<"later">,
  now: number,
  previous: ReadonlyMap<string, number> = new Map(),
) {
  const items = new Map<string, PingLaterItem>();
  for (const item of device.savedMessages) {
    if (keys.has(item.conversationKey) && !Object.hasOwn(entries, item.messageId))
      items.set(item.messageId, savedItem(item));
  }
  const changes: PingStateChange<"later">[] = [];
  const imported = new Map(previous);
  for (const item of device.reminders) {
    if (
      item.remindAt <= now ||
      previous.has(item.messageId) ||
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
      imported.set(id, item.remindAt);
      continue;
    }
    imported.set(id, item.remindAt);
    items.set(
      item.messageId,
      setReminder(items.get(item.messageId) ?? savedItem({ ...item, savedAt: now }), item.remindAt),
    );
  }
  return {
    imported: Array.from(imported),
    reminders: { doc: "later" as const, changes },
    input: {
      doc: "later" as const,
      import: true as const,
      changes: Array.from(items, ([id, value]) => ({ id, value, expectedUpdatedAt: null })),
    },
  };
}

// Drafts live in memory. Each return to sync has its own new batch, regardless of earlier imports.
export function pendingPhoneDrafts(source: Iterable<[string, PingDraft]>, enabled: boolean) {
  return enabled ? Array.from(source).filter(([key]) => key.startsWith("g:")) : [];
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
  quietUntil = 0,
) {
  const prefix = "ping-later:" + scope + ":";
  const cancel = new Set<string>();
  const retained = new Set<string>();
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
        (entry.value?.state !== "in_progress" || entry.value.remindAt !== at || at < quietUntil) &&
        pending.has(identifier)
      )
        cancel.add(identifier);
    }
  }
  let slots = limit;
  const replaceable: { at: number; identifier: string }[] = [];
  // The account cleanup path removes every alarm. A different computer under the
  // same account may have no Later document, or only part of it, for a while.
  const computer = scope.slice(0, scope.lastIndexOf(',"') + 1);
  for (const identifier of pending) {
    if (cancel.has(identifier)) continue;
    const alarm = /^ping-later:(\[.*\]|[^:]+):(.+):(\d+)$/u.exec(identifier);
    if (alarm) {
      const [, owner, id, time] = alarm;
      const at = Number(time);
      const own = owner === scope;
      const entry = entries && entries !== "off" ? entries[id!] : undefined;
      const sameComputer = computer && owner!.startsWith(computer);
      const unchanged = entry?.value?.state === "in_progress" && entry.value.remindAt === at;
      const key = id + ":" + time;
      if (
        (!own && sameComputer) ||
        (own && entries === "off") ||
        at < quietUntil ||
        (entries && entries !== "off" && (own || entry) && !unchanged) ||
        retained.has(key) ||
        local.get(id!) === at
      ) {
        cancel.add(identifier);
        continue;
      }
      // An OS alarm can be late. A host claim or the passing of its due time isn't a cancellation.
      retained.add(key);
      // Only displace an alarm we can restore from this snapshot.
      if (unchanged && !entry.value.notifiedBy && at > now && Number.isFinite(limit))
        replaceable.push({ at, identifier });
    }
    slots--;
  }
  replaceable.sort((a, b) => a.at - b.at);
  const schedule = upcoming
    .sort((a, b) => a.at - b.at)
    .flatMap((alarm) => {
      if (
        alarm.at < quietUntil ||
        local.get(alarm.id) === alarm.at ||
        retained.has(alarm.id + ":" + alarm.at)
      )
        return [];
      if (slots <= 0) {
        const last = replaceable.at(-1);
        if (!last || last.at <= alarm.at) return [];
        replaceable.pop();
        cancel.add(last.identifier);
        slots++;
      }
      const identifier =
        entries === "off" ? "messaging-reminder:" + alarm.id : prefix + alarm.id + ":" + alarm.at;
      slots--;
      return pending.has(identifier) ? [] : [{ ...alarm, identifier }];
    });
  return { schedule, cancel: Array.from(cancel) };
}

// A conflict stays in front until the person chooses which draft to keep.
export function phoneCurrentDrafts(
  saved: PingStateEntries<"drafts"> | null,
  pending: readonly PingStateChange<"drafts">[],
  conflicts: ReadonlyMap<string, WireDraft>,
) {
  return currentDrafts(saved ?? {}, [
    ...pending,
    ...Array.from(conflicts, ([id, value]) => ({ id, value })),
  ]);
}

// Undefined means the snapshot is still loading. A synced deletion must never revive the phone's import source.
export function phoneDraftValue(remote: PingStateEntries<"drafts">[string] | null | undefined) {
  return remote === undefined ? undefined : (remote?.value ?? null);
}
