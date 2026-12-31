import { pingQuiet, type PingNotificationPrefs } from "@t3tools/client-runtime/state/ping-notify";
import { pingChoiceToken, pingSearchChoices } from "@t3tools/client-runtime/state/ping-search";
import {
  channelTimeline,
  threadTimeline,
  type MessagingTimelineItem,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { PingKeywordMatcher } from "@t3tools/shared/pingKeywords";
import { msg, type M } from "gt-i18n";

/**
 * Locates `messageId` in the merged items of either a channel (`rootId === null`) or an open
 * thread (`rootId !== null`), returning whether it is in the current view or another thread (C6).
 */
export function locateConversationMessage(
  merged: ReadonlyArray<MessagingTimelineItem>,
  rootId: string | null,
  messageId: string,
): { readonly _tag: "channel" } | { readonly _tag: "thread"; readonly rootId: string } | null {
  if (rootId !== null) {
    return threadTimeline(merged, rootId).some((entry) => entry.id === messageId)
      ? { _tag: "channel" }
      : null;
  }
  const timeline = channelTimeline(merged);
  if (timeline.some((entry) => entry.id === messageId)) {
    return { _tag: "channel" };
  }
  const reply = merged.find((entry) => entry.kind === "message" && entry.message.id === messageId);
  if (reply?.kind === "message" && reply.message.rootId) {
    return { _tag: "thread", rootId: reply.message.rootId };
  }
  return null;
}

/** Server Ping search is only valid while `search` is on and the conversation is a group (never confidential DMs). */
export function shouldUseServerPingSearch(searchOn: boolean, groupId: string | null): boolean {
  return searchOn && groupId !== null;
}

/** Deduplicated matched keyword excerpts from a non-confidential message body (C8). */
export function matchedPingKeywords(
  body: string,
  matcher: PingKeywordMatcher | null,
): ReadonlyArray<string> {
  if (!matcher || !body) return [];
  const seen = new Set<string>();
  const matches: string[] = [];
  for (const { start, end } of matcher.ranges(body)) {
    const word = body.slice(start, end);
    const key = word.toLowerCase();
    if (word && !seen.has(key)) {
      seen.add(key);
      matches.push(word);
    }
  }
  return matches;
}

/** Computes the initial Ping search input when opening Search from a conversation or `/search`. */
export function initialPingSearchQuery(input: {
  readonly overview: TeamRelayChatOverview;
  readonly currentGroupId?: string | null;
  readonly initialQuery?: string;
}): string {
  if (input.initialQuery) return input.initialQuery;
  if (!input.currentGroupId) return "";
  const choices = pingSearchChoices(input.overview);
  const current = choices.in.find((candidate) => candidate.id === input.currentGroupId);
  return current ? `${pingChoiceToken("in", choices.in, current)} ` : "";
}

function formatPauseUntil(until: number, now: number): string {
  const target = new Date(until);
  const current = new Date(now);
  return target.toDateString() === current.toDateString()
    ? target.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : target.toLocaleString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

/** "Paused until 5:00 PM", "Outside your notification schedule", or null while active. */
export function formatPingQuietLabel(
  prefs: PingNotificationPrefs,
  now: number,
  m: M,
): string | null {
  const quiet = pingQuiet(prefs, now);
  if (quiet === null) return null;
  if (quiet._tag === "schedule") return m(msg("Outside your notification schedule"));
  return m(msg`Paused until ${{ time: formatPauseUntil(quiet.until, now) }}`);
}
