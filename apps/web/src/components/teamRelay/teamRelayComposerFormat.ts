export type TeamRelayFormat =
  | "bold"
  | "italic"
  | "strike"
  | "link"
  | "bullets"
  | "numbers"
  | "quote"
  | "code"
  | "codeBlock";

export interface FormattedDraft {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const INLINE_MARKERS: Partial<Record<TeamRelayFormat, string>> = {
  bold: "**",
  italic: "*",
  strike: "~~",
  code: "`",
};

const LINE_PREFIXES: Partial<Record<TeamRelayFormat, RegExp>> = {
  bullets: /^- /,
  numbers: /^\d+\. /,
  quote: /^> /,
};

/** The Mod+key chords the composer formats with. */
export const FORMAT_SHORTCUT_KEYS = new Map<string, TeamRelayFormat>([
  ["b", "bold"],
  ["i", "italic"],
  ["e", "code"],
]);

/** Applies `format` as Markdown to `text[start..end]`, returning the new text and selection. */
export function applyFormat(
  text: string,
  start: number,
  end: number,
  format: TeamRelayFormat,
): FormattedDraft {
  const marker = INLINE_MARKERS[format];
  if (marker) return toggleInline(text, start, end, marker);
  const prefix = LINE_PREFIXES[format];
  if (prefix) return toggleLines(text, start, end, format, prefix);
  const selected = text.slice(start, end);
  if (format === "link") {
    const next = `${text.slice(0, start)}[${selected}](url)${text.slice(end)}`;
    const url = start + selected.length + 3;
    return { text: next, start: url, end: url + 3 };
  }
  const before = start === 0 || text[start - 1] === "\n" ? "" : "\n";
  const after = end === text.length || text[end] === "\n" ? "" : "\n";
  const open = `${before}\`\`\`\n`;
  return {
    text: `${text.slice(0, start)}${open}${selected}\n\`\`\`${after}${text.slice(end)}`,
    start: start + open.length,
    end: end + open.length,
  };
}

function toggleInline(text: string, start: number, end: number, marker: string): FormattedDraft {
  const size = marker.length;
  const wrapped =
    text.slice(start - size, start) === marker &&
    text.slice(end, end + size) === marker &&
    // `*` inside `**bold**` is bold's marker, not italic's.
    text[start - size - 1] !== marker[0] &&
    text[end + size] !== marker[0];
  if (wrapped) {
    return {
      text: text.slice(0, start - size) + text.slice(start, end) + text.slice(end + size),
      start: start - size,
      end: end - size,
    };
  }
  return {
    text: text.slice(0, start) + marker + text.slice(start, end) + marker + text.slice(end),
    start: start + size,
    end: end + size,
  };
}

function toggleLines(
  text: string,
  start: number,
  end: number,
  format: TeamRelayFormat,
  prefix: RegExp,
): FormattedDraft {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", end > start && text[end - 1] === "\n" ? end - 1 : end);
  const to = lineEnd === -1 ? text.length : lineEnd;
  const lines = text.slice(from, to).split("\n");
  const remove = lines.every((line) => prefix.test(line));
  const next = lines.map((line, index) =>
    remove
      ? line.replace(prefix, "")
      : `${format === "bullets" ? "- " : format === "numbers" ? `${index + 1}. ` : "> "}${line}`,
  );
  const block = next.join("\n");
  const firstShift = next[0]!.length - lines[0]!.length;
  return {
    text: text.slice(0, from) + block + text.slice(to),
    start: Math.max(from, start + firstShift),
    end: end + block.length - (to - from),
  };
}
