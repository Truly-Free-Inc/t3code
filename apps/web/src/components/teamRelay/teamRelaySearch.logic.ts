/** Message markdown as one line of plain text, for search result snippets. */
export function plainSnippet(markdown: string): string {
  const lines = markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*$/gmu, "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const bare = line
        .replace(/^\s*(?:>\s?)+/u, "")
        .replace(/^\s*#{1,6}\s+/u, "")
        .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/u, "");
      return { bare, block: /^\s*(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s)/u.test(line) };
    });
  // Headings and list items keep a visible break, so a list doesn't read as one sentence.
  const text = lines
    .map(({ bare, block }, index) =>
      index === 0 ? bare : `${block || lines[index - 1]!.block ? " · " : " "}${bare}`,
    )
    .join("")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/<((?:https?|mailto):[^>\s]+)>/gu, "$1")
    .replace(/`+([^`]+?)`+/gu, "$1")
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, "$2")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/gu, "$1")
    .replace(/(^|[^\p{L}\p{N}*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1$2");
  return text.replace(/\s+/gu, " ").trim();
}

function termPattern(query: string) {
  const terms = [...new Set(query.trim().split(/\s+/u).filter(Boolean))]
    .toSorted((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return terms.length === 0 ? null : new RegExp(terms.join("|"), "giu");
}

/**
 * Starts the snippet a few words before the first match when the match would fall past the
 * two lines a result row shows; a match already in view keeps the message's start.
 */
export function excerptAround(text: string, query: string, lead = 40, shownUpTo = 100): string {
  const pattern = termPattern(query);
  const index = pattern ? text.search(pattern) : -1;
  if (index <= shownUpTo) return text;
  const space = text.lastIndexOf(" ", index - lead);
  const start = space === -1 ? index - lead : space + 1;
  return `…${text.slice(start)}`;
}

/** The snippet split into plain and matched runs; every query word is matched, any case. */
export function highlightParts(
  text: string,
  query: string,
): ReadonlyArray<{ readonly text: string; readonly match: boolean }> {
  const pattern = termPattern(query);
  if (!pattern) return text === "" ? [] : [{ text, match: false }];
  const parts: Array<{ text: string; match: boolean }> = [];
  let last = 0;
  for (const found of text.matchAll(pattern)) {
    const at = found.index;
    if (at > last) parts.push({ text: text.slice(last, at), match: false });
    parts.push({ text: found[0], match: true });
    last = at + found[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts;
}
