import { githubEmojiMap } from "@t3tools/client-runtime/pull-request-markdown";

export function emojiMatches(query: string, limit: number) {
  const needle = query.toLowerCase().replace(/:$/, "");
  const matches: { alias: string; emoji: string }[] = [];
  const seen = new Set<string>();
  for (const [alias, emoji] of githubEmojiMap()) {
    if (seen.has(emoji) || !alias.startsWith(needle)) continue;
    seen.add(emoji);
    matches.push({ alias, emoji });
    if (matches.length === limit) break;
  }
  return matches;
}
