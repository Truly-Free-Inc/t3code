import { githubEmojiMap } from "@t3tools/client-runtime/pull-request-markdown";

export interface TeamRelayEmoji {
  readonly alias: string;
  readonly emoji: string;
}

export function emojiMatches(query: string, limit: number) {
  const needle = query.toLowerCase().replace(/:$/, "");
  const matches: TeamRelayEmoji[] = [];
  const seen = new Set<string>();
  for (const [alias, emoji] of githubEmojiMap()) {
    if (seen.has(emoji) || !alias.startsWith(needle)) continue;
    seen.add(emoji);
    matches.push({ alias, emoji });
    if (matches.length === limit) break;
  }
  return matches;
}

export type TeamRelayEmojiCategory =
  | "smileys"
  | "people"
  | "nature"
  | "food"
  | "travel"
  | "activities"
  | "objects"
  | "symbols"
  | "flags";

// gemoji lists emoji in Unicode category order; each category starts at its first alias here.
const CATEGORY_STARTS: ReadonlyArray<readonly [string, TeamRelayEmojiCategory]> = [
  ["grinning", "smileys"],
  ["wave", "people"],
  ["monkey_face", "nature"],
  ["grapes", "food"],
  ["earth_africa", "travel"],
  ["jack_o_lantern", "activities"],
  ["eyeglasses", "objects"],
  ["atm", "symbols"],
  ["checkered_flag", "flags"],
];

let byCategory: ReadonlyMap<TeamRelayEmojiCategory, ReadonlyArray<TeamRelayEmoji>> | undefined;

/** Every emoji once, under its Unicode category. */
export function emojiByCategory() {
  if (byCategory) return byCategory;
  const starts = new Map(CATEGORY_STARTS);
  const groups = new Map<TeamRelayEmojiCategory, TeamRelayEmoji[]>(
    CATEGORY_STARTS.map(([, category]) => [category, []]),
  );
  const seen = new Set<string>();
  let current: TeamRelayEmojiCategory = "smileys";
  for (const [alias, emoji] of githubEmojiMap()) {
    current = starts.get(alias) ?? current;
    if (seen.has(emoji)) continue;
    seen.add(emoji);
    groups.get(current)!.push({ alias, emoji });
  }
  byCategory = groups;
  return groups;
}
