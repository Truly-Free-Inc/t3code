import { pingQuiet, type PingNotificationPrefs } from "@t3tools/client-runtime/state/ping-notify";
import { pingChoiceToken, pingSearchChoices } from "@t3tools/client-runtime/state/ping-search";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { msg, type M } from "gt-i18n";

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
