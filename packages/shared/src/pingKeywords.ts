/**
 * The words a person asked Ping to notify them about: whole words, in any case. The server counts
 * with this and clients notify and highlight with it, so all three agree.
 */
const WORD = "[\\p{L}\\p{N}\\p{M}_]";
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Trimmed, without blanks or the same word twice, in the order they were added. */
export function cleanPingKeywords(keywords: ReadonlyArray<string>): ReadonlyArray<string> {
  const byWord = new Map<string, string>();
  for (const keyword of keywords) {
    const word = keyword.normalize("NFC").trim().replace(/\s+/gu, " ");
    if (word && !byWord.has(word.toLowerCase())) byWord.set(word.toLowerCase(), word);
  }
  return [...byWord.values()];
}

export interface PingKeywordRange {
  readonly start: number;
  readonly end: number;
}

export interface PingKeywordMatcher {
  readonly matches: (text: string) => boolean;
  readonly ranges: (text: string) => ReadonlyArray<PingKeywordRange>;
}

/** Null when there is nothing to look for. */
export function pingKeywordMatcher(keywords: ReadonlyArray<string>): PingKeywordMatcher | null {
  // Longest first, so "release notes" isn't taken for "release".
  const words = [...cleanPingKeywords(keywords)].sort((a, b) => b.length - a.length);
  if (words.length === 0) return null;
  const any = words.map((word) => word.split(" ").map(escape).join("\\s+")).join("|");
  const source = `(?<!${WORD})(?:${any})(?!${WORD})`;
  const first = new RegExp(source, "iu");
  const every = new RegExp(source, "giu");
  return {
    matches: (text) => first.test(text),
    ranges: (text) =>
      Array.from(text.matchAll(every), (match) => ({
        start: match.index,
        end: match.index + match[0].length,
      })),
  };
}
