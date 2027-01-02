import { openUiFences, parseOpenUiProgram } from "./program.ts";
import { programMarkdown } from "./programMarkdown.ts";

const MAX_CACHED_PROGRAMS = 32;
// A reply streams on after its block is closed, and every update converts the whole reply again.
const converted = new Map<string, string | null>();

function convertProgram(code: string): string | null {
  const known = converted.get(code);
  if (known !== undefined) return known;
  const root = parseOpenUiProgram(code);
  let result: string | null = null;
  try {
    if (root) result = programMarkdown(root);
  } catch {
    // Preserve the original fence if its props cannot be represented as markdown.
  }
  if (converted.size >= MAX_CACHED_PROGRAMS) converted.delete(converted.keys().next().value!);
  converted.set(code, result);
  return result;
}

/**
 * Rewrites each closed `openui-lang` fence as escaped plain markdown for clients that cannot draw
 * it. A fence it cannot convert with certainty, or one still streaming, is left as written.
 */
export function openUiFencesToMarkdown(markdown: string): string {
  try {
    if (!/openui/i.test(markdown)) return markdown;
    const lines = markdown.split("\n");
    const out: string[] = [];
    let offset = 0;
    for (const { start, end, code } of openUiFences(lines)) {
      const result = code === null ? null : convertProgram(code);
      if (result === null) continue;
      for (; offset < start; offset++) out.push(lines[offset]!);
      if (out.at(-1)?.trim()) out.push("");
      out.push(result);
      if (lines[end]?.trim()) out.push("");
      offset = end;
    }
    if (offset === 0) return markdown;
    for (; offset < lines.length; offset++) out.push(lines[offset]!);
    return out.join("\n");
  } catch {
    return markdown;
  }
}
