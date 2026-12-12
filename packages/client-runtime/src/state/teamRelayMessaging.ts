import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatAction,
  type TeamRelayChatChannel,
  type TeamRelayChatHistory,
  type TeamRelayChatMessage,
  type TeamRelayChatOverview,
  type TeamRelayChatPerson,
  type TeamRelayConversation,
  type TeamRelayThreadActivityEntry,
  type TruSpherePushDevice,
  type TruSpherePushPlatform,
  type TruSpherePushPreferences,
} from "@t3tools/contracts";

import type { TeamRelayLiveState } from "./teamRelay.ts";

/**
 * Messaging presentation shared by both mobile apps: which conversations to list, what a
 * conversation or thread shows, and the actions a tap sends. No I/O; screens own the calls.
 */

export type MessagingTimelineItem =
  | { readonly kind: "message"; readonly id: string; readonly message: TeamRelayChatMessage }
  | {
      readonly kind: "activity";
      readonly id: string;
      readonly entry: TeamRelayThreadActivityEntry;
    };

const PUBKEY = /^[0-9a-f]{64}$/;
const GROUP_ID = /^[a-z0-9_-]{1,64}$/;

/** `g:<groupId>` or `c:<pubkey>`, as `teamRelayConversationKey` writes it. */
export function parseConversationKey(key: string | null | undefined): TeamRelayConversation | null {
  if (!key) return null;
  const value = key.slice(2);
  if (key.startsWith("g:") && GROUP_ID.test(value)) return { _tag: "group", groupId: value };
  if (key.startsWith("c:") && PUBKEY.test(value)) return { _tag: "confidential", peer: value };
  return null;
}

export function displayName(pubkey: string, people: ReadonlyArray<TeamRelayChatPerson>): string {
  return people.find((person) => person.pubkey === pubkey)?.displayName ?? pubkey.slice(0, 8);
}

/** People to start a conversation with or mention: one entry each, never this person. */
export function otherPeople(overview: Pick<TeamRelayChatOverview, "me" | "people">) {
  return overview.people.filter(
    (person) => person.pubkey !== overview.me && person.sameAs === undefined,
  );
}

function dmTitle(channel: TeamRelayChatChannel, overview: TeamRelayChatOverview): string {
  const names = channel.members
    .filter((member) => member !== overview.me)
    .map((member) => displayName(member, overview.people));
  return names.length > 0 ? names.join(", ") : channel.name;
}

export type MessagingSectionId = "channels" | "dms" | "threads" | "confidential";

export interface MessagingConversationRow {
  readonly key: string;
  readonly conversation: TeamRelayConversation;
  readonly title: string;
  readonly kind: TeamRelayChatChannel["kind"] | "confidential";
  readonly lastActivityAt: number;
  readonly unreadCount: number;
  readonly mentionCount: number;
  /** Readable without joining: a public channel this person hasn't joined. */
  readonly joined: boolean;
  readonly archived: boolean;
}

export interface MessagingSection {
  readonly id: MessagingSectionId;
  readonly rows: ReadonlyArray<MessagingConversationRow>;
}

/**
 * The conversation list: channels, DMs, shared threads and confidential DMs, each newest first.
 * A live ping counts as activity, so a conversation moves up before the overview refreshes.
 * Empty sections are left out.
 */
export function messagingSections(
  overview: TeamRelayChatOverview,
  pings: Readonly<Record<string, number>> = {},
): ReadonlyArray<MessagingSection> {
  const row = (channel: TeamRelayChatChannel): MessagingConversationRow => {
    const conversation: TeamRelayConversation = { _tag: "group", groupId: channel.groupId };
    const key = teamRelayConversationKey(conversation);
    return {
      key,
      conversation,
      title: channel.kind === "dm" ? dmTitle(channel, overview) : channel.name,
      kind: channel.kind,
      lastActivityAt: Math.max(channel.lastActivityAt, pings[key] ?? 0),
      unreadCount: channel.unreadCount ?? 0,
      mentionCount: channel.mentionCount ?? 0,
      joined: channel.member,
      archived: channel.archived === true,
    };
  };
  const newestFirst = (a: MessagingConversationRow, b: MessagingConversationRow) =>
    b.lastActivityAt - a.lastActivityAt || a.title.localeCompare(b.title);
  const byKind = (kinds: ReadonlyArray<TeamRelayChatChannel["kind"]>) =>
    overview.channels
      .filter((channel) => kinds.includes(channel.kind))
      .map(row)
      .sort(newestFirst);
  const confidential = overview.confidentialPeers
    .map((entry): MessagingConversationRow => {
      const conversation: TeamRelayConversation = { _tag: "confidential", peer: entry.peer };
      const key = teamRelayConversationKey(conversation);
      return {
        key,
        conversation,
        title: displayName(entry.peer, overview.people),
        kind: "confidential",
        lastActivityAt: Math.max(entry.lastActivityAt, pings[key] ?? 0),
        unreadCount: 0,
        mentionCount: 0,
        joined: true,
        archived: false,
      };
    })
    .sort(newestFirst);
  const sections: ReadonlyArray<MessagingSection> = [
    { id: "channels", rows: byKind(["public", "private"]) },
    { id: "dms", rows: byKind(["dm"]) },
    { id: "threads", rows: byKind(["t3_thread"]) },
    { id: "confidential", rows: confidential },
  ];
  return sections.filter((section) => section.rows.length > 0);
}

/**
 * History pages (any order) plus what arrived live, as one timeline. The live copy of a message
 * wins because it carries edits. A deleted message is hidden here, as for everyone else; the
 * relay keeps the original for the org's records.
 */
export function mergeConversation(
  pages: ReadonlyArray<TeamRelayChatHistory>,
  live: TeamRelayLiveState | null,
): ReadonlyArray<MessagingTimelineItem> {
  const messages = new Map<string, TeamRelayChatMessage>();
  const activity = new Map<string, TeamRelayThreadActivityEntry>();
  for (const page of pages) {
    for (const message of page.messages) messages.set(message.id, message);
    for (const entry of page.activity) activity.set(entry.id, entry);
  }
  for (const message of live?.messages ?? []) messages.set(message.id, message);
  for (const entry of live?.activity ?? []) activity.set(entry.id, entry);
  const items: MessagingTimelineItem[] = [];
  for (const message of messages.values())
    if (!live?.deleted.has(message.id)) items.push({ kind: "message", id: message.id, message });
  for (const entry of activity.values()) items.push({ kind: "activity", id: entry.id, entry });
  return items.sort((a, b) => itemCreatedAt(a) - itemCreatedAt(b) || a.id.localeCompare(b.id));
}

const itemCreatedAt = (item: MessagingTimelineItem) =>
  item.kind === "message" ? item.message.createdAt : item.entry.createdAt;

/** What the channel itself shows: thread replies stay in their thread unless also sent here. */
export function channelTimeline(
  items: ReadonlyArray<MessagingTimelineItem>,
): ReadonlyArray<MessagingTimelineItem> {
  return items.filter(
    (item) =>
      item.kind === "activity" ||
      item.message.rootId === undefined ||
      item.message.alsoToChannel === true,
  );
}

/** A thread: its first message, then every reply to it, oldest first. */
export function threadTimeline(
  items: ReadonlyArray<MessagingTimelineItem>,
  rootId: string,
): ReadonlyArray<TeamRelayChatMessage> {
  return items.flatMap((item) =>
    item.kind === "message" && (item.message.id === rootId || item.message.rootId === rootId)
      ? [item.message]
      : [],
  );
}

/**
 * Reply count for a thread's first message: the server's count, or the replies loaded so far
 * when it hasn't counted (older servers).
 */
export function threadReplyCount(
  items: ReadonlyArray<MessagingTimelineItem>,
  message: TeamRelayChatMessage,
): number {
  if (message.replyCount !== undefined) return message.replyCount;
  return items.filter((item) => item.kind === "message" && item.message.rootId === message.id)
    .length;
}

/** Tapping an emoji: takes back this person's own reaction, or adds one. */
export function reactionToggleAction(input: {
  readonly groupId: string;
  readonly message: TeamRelayChatMessage;
  readonly emoji: string;
  readonly clientOperationId: string;
}): TeamRelayChatAction {
  const mine = input.message.reactions?.find(
    (reaction) => reaction.emoji === input.emoji,
  )?.myEventId;
  return mine === undefined
    ? {
        _tag: "react",
        groupId: input.groupId,
        eventId: input.message.id,
        author: input.message.author,
        emoji: input.emoji,
        clientOperationId: input.clientOperationId,
      }
    : {
        _tag: "delete",
        groupId: input.groupId,
        eventId: mine,
        clientOperationId: input.clientOperationId,
      };
}

/**
 * People and bots named as `@Display Name` in a draft, longest name first so "@Ann Lee" wins
 * over "@Ann". Matching ignores case and needs a word boundary after the name.
 */
export function draftMentions(
  draft: string,
  overview: Pick<TeamRelayChatOverview, "me" | "people">,
  picked: ReadonlyArray<TeamRelayChatPerson> = [],
): ReadonlyArray<string> {
  if (!draft.includes("@")) return [];
  const lower = draft.toLowerCase();
  const found = new Set<string>();
  const claimed = new Set<number>();
  // An ambiguous name still consumes the whole mention. Only a picker choice resolves it.
  const names = new Map<string, string | null>();
  for (const person of otherPeople(overview)) {
    const name = person.displayName.trim().toLowerCase();
    if (name) names.set(name, names.has(name) ? null : person.pubkey);
  }
  for (const person of picked) names.set(person.displayName.toLowerCase(), person.pubkey);
  for (const [name, pubkey] of [...names].sort(([a], [b]) => b.length - a.length)) {
    const needle = `@${name}`;
    let at = lower.indexOf(needle);
    while (at !== -1) {
      const next = lower[at + needle.length];
      if (
        !claimed.has(at) &&
        (at === 0 || /\s/u.test(lower[at - 1]!)) &&
        (next === undefined || !/[\p{L}\p{N}_]/u.test(next))
      ) {
        claimed.add(at);
        if (pubkey !== null && name !== "here" && name !== "channel") found.add(pubkey);
      }
      at = lower.indexOf(needle, at + 1);
    }
  }
  return [...found];
}

/** The open `@` token at the end of a draft, for suggesting people to mention. */
export function mentionQuery(draft: string): string | null {
  const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(draft);
  return match ? (match[1] ?? "") : null;
}

/** Replaces the open `@` token with the picked name. */
export function completeMention(draft: string, name: string): string {
  return draft.replace(/@[^\s@]{0,40}$/u, `@${name} `);
}

/**
 * Moving the read cursor after opening a conversation: to the newest message from someone else,
 * only forward, and never over a "mark unread from here" the person set until they read on.
 */
export function readCursorAction(input: {
  readonly conversation: TeamRelayConversation;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly me: string;
  readonly channel: TeamRelayChatChannel | undefined;
}): TeamRelayChatAction | null {
  if (input.conversation._tag !== "group") return null;
  if (input.channel?.manualUnreadAfterEventId !== undefined) return null;
  let newest: TeamRelayChatMessage | undefined;
  for (const item of input.items) {
    if (item.kind !== "message" || item.message.author === input.me) continue;
    if (newest === undefined || item.message.createdAt >= newest.createdAt) newest = item.message;
  }
  if (newest === undefined || !PUBKEY.test(newest.id)) return null;
  const current = input.channel?.readCursor;
  if (current !== undefined && current.at >= newest.createdAt) return null;
  return {
    _tag: "setReadCursor",
    conversation: input.conversation,
    cursor: { eventId: newest.id, at: newest.createdAt },
  };
}

/** "Mark unread from here": the cursor moves to just before this message. */
export function markUnreadAction(input: {
  readonly conversation: TeamRelayConversation;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly messageId: string;
}): TeamRelayChatAction {
  const messages = input.items.flatMap((item) => (item.kind === "message" ? [item.message] : []));
  const index = messages.findIndex((message) => message.id === input.messageId);
  const previous = index > 0 ? messages[index - 1] : undefined;
  return {
    _tag: "setReadCursor",
    conversation: input.conversation,
    cursor:
      previous === undefined || !PUBKEY.test(previous.id)
        ? null
        : { eventId: previous.id, at: previous.createdAt },
  };
}

/** A client id for one send, so a retry after an unknown outcome never posts twice. */
export function newClientOperationId(random: () => number = Math.random): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "m";
  for (let index = 0; index < 20; index += 1)
    id += alphabet[Math.floor(random() * alphabet.length)] ?? "0";
  return id;
}

/** Attachments over this go through a desktop: the action carries base64 over the socket. */
export const MESSAGING_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** The in-app path for a conversation, optionally opened on one thread. */
function messagingConversationPath(input: {
  readonly environmentId: EnvironmentId | string;
  readonly conversationKey: string;
  readonly rootId?: string | undefined;
}): string {
  const base = `/messaging/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.conversationKey)}`;
  return input.rootId === undefined ? base : `${base}?thread=${encodeURIComponent(input.rootId)}`;
}

/**
 * Push data from the TruSphere relay is opaque: an environment, a conversation key and maybe a
 * thread, never message text. Returns the path to open, or null for a payload this build can't
 * route (the app then just opens).
 */
export function messagingPushPath(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const environmentId = record.environmentId;
  const conversationKey = record.conversationKey;
  const rootId = record.rootId;
  if (typeof environmentId !== "string" || environmentId.length === 0) return null;
  if (typeof conversationKey !== "string" || parseConversationKey(conversationKey) === null)
    return null;
  return messagingConversationPath({
    environmentId,
    conversationKey,
    rootId: typeof rootId === "string" && PUBKEY.test(rootId) ? rootId : undefined,
  });
}

/**
 * What a new device registers with: previews show a generic line until the person chooses
 * otherwise, and confidential DMs are always generic on the relay's side.
 */
function defaultPushPreferences(timeZone: string): TruSpherePushPreferences {
  return {
    previewMode: "generic",
    dnd: { enabled: false, start: "22:00", end: "07:00", tz: timeZone },
    keywords: [],
  };
}

/** The `POST /push/devices` body for this phone on one relay. */
export function pushDeviceRegistration(input: {
  readonly platform: Extract<TruSpherePushPlatform, "apns" | "fcm">;
  readonly token: string;
  readonly deviceId: string;
  readonly relayUrl: string;
  readonly pubkey: string;
  readonly timeZone: string;
  readonly preferences?: TruSpherePushPreferences;
}): TruSpherePushDevice {
  return {
    platform: input.platform,
    token: input.token,
    deviceId: input.deviceId,
    relayUrl: input.relayUrl,
    pubkey: input.pubkey,
    preferences: input.preferences ?? defaultPushPreferences(input.timeZone),
  };
}
