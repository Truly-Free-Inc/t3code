import type {
  PingInbox,
  PingInboxEvent,
  PingInboxInput,
  PingInboxThread,
} from "@t3tools/contracts/pingInbox";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { TeamRelayChatEvent } from "@t3tools/contracts/teamRelayChat";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Stream from "effect/Stream";

import { newestByD, type TeamRelayChat } from "../TeamRelayChat.ts";
import { makeChatMessages } from "../chatMessages.ts";
import { KIND, tagValue, tagValues, threadRefsOf, type NostrEvent } from "../nostr.ts";
import { parseInviteReaction, reactionTarget } from "../threadInvites.ts";
import type { PingState } from "./PingState.ts";

const WINDOW = 100;
const HEX = /^[0-9a-f]{64}$/;
const rootOf = (event: NostrEvent) => threadRefsOf(event).rootId ?? event.id;
const groupOf = (event: NostrEvent) => tagValue(event, "h") ?? "";
const threadId = (event: NostrEvent) => groupOf(event) + ":" + rootOf(event);
const distinct = (events: readonly NostrEvent[]) => [
  ...new Map(events.map((e) => [e.id, e])).values(),
];
const mentions = (event: NostrEvent, keys: ReadonlySet<string>) =>
  tagValues(event, "p").some((key) => keys.has(key));

/** Only kind 9 can supply excerpts. Both ends of a reaction or reply must be in the same group. */
function inboxOf(
  view: PingInboxInput["view"],
  me: string,
  keys: ReadonlySet<string>,
  groups: ReadonlySet<string>,
  state: PingStateEntries<"threads">,
  events: readonly NostrEvent[],
  text: ReadonlyMap<string, string>,
): PingInbox {
  const messages = new Map<string, NostrEvent>();
  const automatic = new Set<string>();
  const replies = new Map<string, NostrEvent[]>();
  const eligible = events.filter((e) => groups.has(groupOf(e)));
  for (const event of eligible) {
    if (event.kind !== KIND.chat) continue;
    messages.set(event.id, event);
    const id = threadId(event);
    if (keys.has(event.pubkey) || mentions(event, keys)) automatic.add(id);
    if (rootOf(event) !== event.id) {
      const list = replies.get(id) ?? [];
      list.push(event);
      replies.set(id, list);
    }
  }
  const follows = (id: string) => state[id]?.value?.follow ?? automatic.has(id);
  const excerpt = (e: NostrEvent) => ({
    id: e.id,
    groupId: groupOf(e),
    author: e.pubkey,
    at: e.created_at * 1000,
    text: text.get(e.id) ?? "",
  });
  const activity: PingInboxEvent[] = [];
  const threads: PingInboxThread[] = [];
  for (const event of eligible) {
    const id = threadId(event);
    if (view === "threads") {
      if (event.kind !== KIND.chat || rootOf(event) !== event.id || !follows(id)) continue;
      const children = replies.get(id) ?? [];
      // An ordinary post becomes a thread with its first reply, or an explicit follow.
      if (!children.length && !state[id]?.value?.follow) continue;
      threads.push({
        ...excerpt(event),
        replies: children.map(excerpt).sort((a, b) => a.at - b.at),
      });
      continue;
    }
    if (keys.has(event.pubkey)) continue;
    if (event.kind === KIND.chat) {
      const root = messages.get(rootOf(event));
      const inThread =
        rootOf(event) !== event.id && !!root && groupOf(root) === groupOf(event) && follows(id);
      const mention = mentions(event, keys);
      if (mention || inThread)
        activity.push({
          ...excerpt(event),
          kind: mention ? "mention" : "reply",
          target: event.id,
          inThread,
        });
    } else if (event.kind === KIND.groupPutUser && mentions(event, keys)) {
      activity.push({ ...excerpt(event), kind: "invite", inThread: false });
    } else if (event.kind === KIND.reaction && !parseInviteReaction(event)) {
      const target = messages.get(reactionTarget(event) ?? "");
      if (
        !target ||
        !keys.has(target.pubkey) ||
        groupOf(target) !== groupOf(event) ||
        event.content.length > 64
      )
        continue;
      activity.push({
        ...excerpt(event),
        kind: "reaction",
        target: target.id,
        text: text.get(target.id) ?? "",
        reaction: event.content || "+",
        inThread: false,
      });
    }
  }
  return { me, activity: activity.sort((a, b) => b.at - a.at).slice(0, WINDOW), threads };
}

const readThreads = (state: Pick<PingState["Service"], "read">) =>
  state.read("threads").pipe(
    Effect.catchIf(
      (e) => e.reason === "disabled",
      () => Effect.succeed<PingStateEntries<"threads">>({}),
    ),
  );

/** Rebuild a bounded window on demand. The chat cache holds only pages opened on this computer. */
export const read = Effect.fn("PingInbox.read")(function* (
  chat: Pick<TeamRelayChat["Service"], "personSession">,
  state: Pick<PingState["Service"], "read">,
  { view }: PingInboxInput,
) {
  if (view === "activity") yield* state.read("activity");
  const threads = view === "threads" ? yield* state.read("threads") : yield* readThreads(state);
  const { connection, secretKey, me, keys } = yield* chat.personSession;
  const mine = yield* keys;
  const own = new Set(mine);
  const members = newestByD(yield* connection.query([{ kinds: [KIND.groupMembers] }]));
  const groups = new Set<string>();
  for (const list of members.values()) {
    for (const [name, ...aliases] of list.tags) {
      if (name === "keys" && aliases.includes(me)) for (const key of aliases) own.add(key);
    }
  }
  for (const [id, list] of members) if (mentions(list, own)) groups.add(id);
  const seed = distinct(
    yield* connection.query([
      { kinds: [KIND.chat], authors: [...own], limit: WINDOW },
      { kinds: [KIND.chat], "#p": [...own], limit: WINDOW },
      ...(view === "activity"
        ? [{ kinds: [KIND.groupPutUser, KIND.reaction], "#p": [...own], limit: WINDOW }]
        : []),
    ]),
  ).filter((e) => groups.has(groupOf(e)));
  const saved = Object.values(threads)
    .filter((entry) => entry.value?.follow)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, WINDOW)
    .map((entry) => entry.id.split(":")[1]!);
  const posts = seed.filter((e) => e.kind === KIND.chat);
  const roots = [...new Set([...saved, ...posts.map(rootOf).filter((id) => HEX.test(id))])];
  const ownPosts = posts.filter((e) => own.has(e.pubkey)).map((e) => e.id);
  const filters = [
    ...(roots.length ? [{ kinds: [KIND.chat], "#e": roots, limit: WINDOW }] : []),
    ...(view === "activity" && ownPosts.length
      ? [{ kinds: [KIND.reaction], "#e": ownPosts, limit: WINDOW }]
      : []),
  ];
  const related = filters.length ? yield* connection.query(filters) : [];
  const known = new Set(posts.map((e) => e.id));
  const targets = seed
    .filter((e) => e.kind === KIND.reaction)
    .map(reactionTarget)
    .filter((id): id is string => !!id && HEX.test(id));
  const ids = [...new Set([...roots, ...targets])].filter((id) => !known.has(id));
  const missing = ids.length
    ? yield* connection.query([{ kinds: [KIND.chat], ids, limit: ids.length }])
    : [];
  const events = distinct([...seed, ...related, ...missing]);
  const messages = events.filter((e) => e.kind === KIND.chat && groups.has(groupOf(e)));
  const projector = makeChatMessages(connection, secretKey);
  // A relay filter takes at most 500 tag values, including the ids used for edits.
  const projected = yield* projector.project(messages.slice(0, 500), false, true);
  if (messages.length > 500)
    projected.push(...(yield* projector.project(messages.slice(500), false, true)));
  const text = new Map(
    projected.map((m) => [m.id, m.content.trim().replace(/\s+/gu, " ").slice(0, 240)]),
  );
  return inboxOf(view, me, own, groups, threads, events, text);
});

/** Use chat's participation check unless an explicit choice or an earlier mention decides it. */
export const notification = Effect.fn("PingInbox.notification")(function* (
  chat: Pick<TeamRelayChat["Service"], "personSession">,
  state: Pick<PingState["Service"], "read">,
  event: TeamRelayChatEvent,
) {
  if (event._tag !== "incoming" || !event.message.rootId || !event.key.startsWith("g:"))
    return event;
  const groupId = event.key.slice(2);
  const root = event.message.rootId;
  const entries = yield* state.read("threads");
  const choice = entries[groupId + ":" + root]?.value;
  if (choice) return { ...event, inThread: choice.follow };
  if (event.inThread) return event;
  const person = yield* chat.personSession;
  const mine = yield* person.keys;
  const mentions = yield* person.connection.query([
    { kinds: [KIND.chat], "#h": [groupId], ids: [root], "#p": mine, limit: 1 },
    { kinds: [KIND.chat], "#h": [groupId], "#e": [root], "#p": mine, limit: 1 },
  ]);
  return { ...event, inThread: mentions.some((e) => rootOf(e) === root) };
});

/** The normal chat stream covers reconnects. Collapse bursts and send only changed windows. */
export const changes = (
  chat: TeamRelayChat["Service"],
  state: PingState["Service"],
  input: PingInboxInput,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      yield* state.read(input.view);
      const live = chat
        .subscribe({ conversation: null, inbox: input.view }, { present: true })
        .pipe(
          Stream.filter((event) => event._tag === "overviewChanged"),
          Stream.map(() => undefined),
        );
      const synced = state.changes.pipe(
        Stream.filter(
          (event) =>
            event._tag === "snapshot" ||
            (event._tag === "changed" && event.docs.some((d) => d.doc === "threads")),
        ),
        Stream.map(() => undefined),
      );
      return Stream.merge(live, synced).pipe(
        Stream.groupedWithin(100, "1 second"),
        Stream.filter((batch) => batch.length > 0),
        Stream.mapEffect(() => read(chat, state, input)),
        Stream.changesWith((a, b) => Equal.equals(a, b)),
      );
    }),
  );
