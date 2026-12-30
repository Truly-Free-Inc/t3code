import type { PingInbox, PingInboxEvent } from "@t3tools/contracts/pingInbox";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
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
      const state = entries[key]?.value;
      const group = groups.get(thread.groupId);
      if (!group || state?.follow === false) return [];
      const readAt = state?.readAt ?? (group.readCursor?.at ?? 0) * 1000;
      const unread = thread.replies.filter((reply) => reply.at > readAt && !mine.has(reply.author));
      const at = thread.replies.at(-1)?.at ?? thread.at;
      return [{ thread, key, unread, at }];
    })
    .sort((a, b) => Number(b.unread.length > 0) - Number(a.unread.length > 0) || b.at - a.at);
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

// English source labels shared by the inbox and its entry points.
export const pingInboxCopy = {
  back: "Back to chat",
  activityWindow:
    "Up to 100 recent events, plus due reminders. Older activity and confidential messages are excluded.",
  threadsWindow:
    "Recent threads and up to 100 saved follows. Older replies and confidential messages are excluded.",
  denied: "You don't have access to this inbox.",
  all: "All",
  mentions: "Mentions",
  apps: "Apps",
  filter: "Filter activity",
  markAll: "Mark all read",
  markRead: "Mark read",
  empty: "No recent activity here.",
  reminder: "Reminder",
  reacted: (name: string, emoji: string) => name + " reacted " + emoji,
  mentioned: (name: string) => name + " mentioned you",
  invited: (name: string) => name + " added you",
  replied: (name: string) => name + " replied",
  noThreads:
    "No followed threads yet. Choose Follow thread on a message or join a thread by replying.",
  open: "Open and reply",
  follow: "Follow thread",
  unfollow: "Unfollow thread",
  jumpActivity: "Jump to Activity",
  jumpThreads: "Jump to Threads",
};
