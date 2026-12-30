import { unreadReplies, type PingInbox, type PingInboxEvent } from "@t3tools/contracts/pingInbox";
import {
  pingStateValue,
  type PingStateChange,
  type PingThreadState,
  type PingStateEntries,
} from "@t3tools/contracts/pingState";
import type { TeamRelayChatMessage, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { PingDestination } from "./pingSidebar.ts";

export type ActivityFilter = "all" | "mentions" | "threads" | "reactions" | "apps";

export function inboxPeople(overview: TeamRelayChatOverview) {
  const mine = new Set([overview.me]);
  const bots = new Set<string>();
  for (const person of overview.people) {
    if (person.sameAs === overview.me) mine.add(person.pubkey);
    if (person.bot) bots.add(person.pubkey);
  }
  const groups = new Map(
    overview.channels.filter((c) => c.member && c.kind !== "t3_thread").map((c) => [c.groupId, c]),
  );
  return { mine, bots, groups };
}

export function participates(mine: ReadonlySet<string>, messages: readonly TeamRelayChatMessage[]) {
  return messages.some((m) => mine.has(m.author) || m.mentions?.some((key) => mine.has(key)));
}

export type ActivityRow =
  | PingInboxEvent
  | {
      kind: "reminder";
      id: string;
      at: number;
      text: string;
      conversationKey?: string;
      target?: string;
    };

export function activityRows(
  inbox: PingInbox,
  overview: TeamRelayChatOverview,
  filter: ActivityFilter,
  later: PingStateEntries<"later"> | null,
  now: number,
) {
  const { groups, bots, mine } = inboxPeople(overview);
  const rows: ActivityRow[] = inbox.activity.filter((e) => {
    if (!groups.has(e.groupId) || mine.has(e.author)) return false;
    switch (filter) {
      case "mentions":
        return e.kind === "mention";
      case "reactions":
        return e.kind === "reaction";
      case "threads":
        return e.inThread;
      case "apps":
        return bots.has(e.author);
      case "all":
        return true;
    }
  });
  if (filter === "all" && later)
    for (const { id, value } of Object.values(later)) {
      if (value?.state !== "in_progress" || value.remindAt === undefined || value.remindAt > now)
        continue;
      const key = value.conversationKey;
      if (key && (!key.startsWith("g:") || !groups.has(key.slice(2)))) continue;
      rows.push({
        kind: "reminder",
        id: ("due:" + value.remindAt + ":" + id).slice(0, 200),
        at: value.remindAt,
        text: value.text ?? "",
        ...(key ? { conversationKey: key } : {}),
        ...(value.eventId ? { target: value.eventId } : {}),
      });
    }
  return rows.sort((a, b) => b.at - a.at);
}

export function threadRows(
  inbox: PingInbox,
  overview: TeamRelayChatOverview,
  entries: PingStateEntries<"threads">,
) {
  const { groups, mine } = inboxPeople(overview);
  return inbox.threads
    .flatMap((thread) => {
      const key = thread.groupId + ":" + thread.id;
      const state = pingStateValue(entries, key);
      const group = groups.get(thread.groupId);
      if (!group || state?.follow === false) return [];
      const unread = unreadReplies(
        thread.replies,
        mine,
        entries,
        key,
        (group.readCursor?.at ?? 0) * 1000,
      );
      const unreadCount =
        unread.length === thread.replies.length ? thread.unreadCount : unread.length;
      return [{ thread, key, unread, unreadCount, at: thread.lastReplyAt }];
    })
    .sort((a, b) => Number(b.unreadCount > 0) - Number(a.unreadCount > 0) || b.at - a.at);
}

/** Only import visits that predate enabling Threads. Later visits mustn't undo an unfollow. */
export function importVisits(
  visits: readonly PingDestination[],
  entries: PingStateEntries<"threads">,
) {
  return visits.flatMap(({ key, rootId }) => {
    if (!/^g:[a-z0-9_-]{1,64}$/.test(key) || !rootId || !/^[a-f0-9]{64}$/.test(rootId)) return [];
    const id = key.slice(2) + ":" + rootId;
    return Object.hasOwn(entries, id)
      ? []
      : [{ id, value: { follow: true }, expectedUpdatedAt: null }];
  });
}

type ThreadEntry = { value: PingThreadState; updatedAt: number } | null;
export function threadReadChange(id: string, entry: ThreadEntry, readAt: number) {
  return { id, value: { ...entry?.value, readAt }, expectedUpdatedAt: entry?.updatedAt ?? null };
}

export async function saveThreadRead(
  id: string,
  at: number,
  current: () => ThreadEntry,
  save: (
    change: ReturnType<typeof threadReadChange>,
    retry: boolean,
  ) => Promise<"conflict" | "failed" | "saved">,
) {
  for (const retry of [true, false]) {
    const entry = current();
    if ((entry?.value.readAt ?? 0) >= at) return;
    if ((await save(threadReadChange(id, entry, at), retry)) !== "conflict") return;
  }
}

/** The first visit establishes a baseline without replacing a watermark synced from another device. */
export function threadReadMark(
  entries: PingStateEntries<"threads">,
  now: number,
  firstVisit: boolean,
): PingStateChange<"threads">[] {
  const prior = entries.prefs;
  if (firstVisit && prior?.value) return [];
  return [
    {
      id: "prefs",
      value: { readAt: Math.max(now, prior?.value?.readAt ?? 0) },
      ...(firstVisit ? { expectedUpdatedAt: prior?.updatedAt ?? null } : {}),
    },
  ];
}
