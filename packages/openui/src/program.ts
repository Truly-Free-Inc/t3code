import { createParser, type ElementNode, type ParseResult } from "@openuidev/lang-core";

import { isOpenUiFenceLanguage } from "./blocks.ts";
import { hubOpenUiPromptLibrary } from "./library.ts";
import { OPENUI_MAX_STATEMENTS, openUiSourceWithinLimits } from "./sourceLimits.ts";

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LEADING_SPACES = /^ */;

let parser: ReturnType<typeof createParser> | undefined;

function finished(result: ParseResult): boolean {
  return (
    result.root !== null &&
    result.queryStatements.length === 0 &&
    result.mutationStatements.length === 0 &&
    result.meta.statementCount <= OPENUI_MAX_STATEMENTS &&
    !result.meta.incomplete &&
    result.meta.errors.every((error) => error.severity === "warning") &&
    result.meta.unresolved.length === 0
  );
}

export function parseOpenUiProgram(code: string): ElementNode | null {
  try {
    if (!openUiSourceWithinLimits(code)) return null;
    parser ??= createParser(hubOpenUiPromptLibrary.toJSONSchema(), hubOpenUiPromptLibrary.root);
    const result = parser.parse(code);
    return finished(result) ? result.root : null;
  } catch {
    return null;
  }
}

interface OpenFence {
  readonly char: string;
  readonly size: number;
  readonly indent: number;
  readonly start: number;
  readonly openUi: boolean;
}

function openingFence(line: string, start: number): OpenFence | null {
  const match = FENCE_LINE.exec(line);
  if (match === null) return null;
  const marker = match[1]!;
  const info = match[2]!;
  if (marker[0] === "`" && info.includes("`")) return null;
  const language = info.trim().split(/\s+/, 1)[0] ?? "";
  return {
    char: marker[0]!,
    size: marker.length,
    indent: LEADING_SPACES.exec(line)![0].length,
    start,
    openUi: isOpenUiFenceLanguage(language),
  };
}

const closesFence = (line: string, fence: OpenFence): boolean => {
  const match = FENCE_LINE.exec(line);
  return (
    match !== null &&
    match[1]![0] === fence.char &&
    match[1]!.length >= fence.size &&
    match[2]!.trim() === ""
  );
};

/** Line offsets include the markers. An unfinished program has no code to parse. */
export function* openUiFences(lines: readonly string[]) {
  let open: OpenFence | null = null;
  for (const [index, raw] of lines.entries()) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (open === null) {
      open = openingFence(line, index);
    } else if (closesFence(line, open)) {
      if (open.openUi) {
        const { start, indent } = open;
        const body = lines.slice(start + 1, index).map((entry) => {
          const spaces = LEADING_SPACES.exec(entry)![0].length;
          return entry.slice(Math.min(spaces, indent));
        });
        yield { start, end: index + 1, code: body.join("\n") };
      }
      open = null;
    }
  }
  if (open?.openUi) yield { start: open.start, end: lines.length, code: null };
}
