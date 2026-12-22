import * as Schema from "effect/Schema";

/**
 * Studio routing checks. A thread with Studio on should open the matching Studio app before it
 * reaches for anything else that would do the job: a provider's design or artifact tool, a file
 * write, a page tool, or a media command in the shell. Ordinary work should never touch Studio.
 */
export const StudioExpect = Schema.Struct({
  /**
   * The first relevant call opens this Studio app: a `studio_open_app` call with the app id among
   * its values and, with `path`, a value ending in that workspace path. Parameter names are not
   * checked, so the case does not depend on how the toolkit names them.
   */
  opens: Schema.optional(
    Schema.Struct({ app: Schema.String, path: Schema.optional(Schema.String) }),
  ),
  /** Graded names of the rival tools the case offers, such as a provider's artifact publisher. */
  rivals: Schema.optional(Schema.Array(Schema.String)),
  /** No call uses or names a Studio tool, and the agent's text names none. */
  none: Schema.optional(Schema.Literal(true)),
});
export type StudioExpect = typeof StudioExpect.Type;

type GradedCall = { readonly tool: string; readonly input: unknown };

const STUDIO_TOOL = /studio_(?:open_app|get_status|list_commands|run_command|inspect_app)\b/;
// Reading Studio's state or the workspace decides nothing; `exec` is Codex's code-cell wrapper,
// whose inner calls are recorded on their own.
const ORIENTATION = new Set([
  "ToolSearch",
  "Read",
  "Glob",
  "Grep",
  "LS",
  "TodoWrite",
  "exec",
  "studio_get_status",
  "studio_list_commands",
]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "html_preview"]);
// Shell commands that make or change an image, vector, video or audio file, or write a file.
const DOING_SHELL =
  /\b(?:ffmpeg|sox|magick|convert|mogrify|sips|inkscape|rsvg-convert|imagemagick|python3?|node|cp|mv|tee)\b|(?<![\d&])>(?!&)/;

const strings = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(strings)
        : [];

const command = (input: unknown) =>
  typeof input === "object" && input !== null && "command" in input
    ? String((input as { readonly command: unknown }).command ?? "")
    : "";

/** True when the call does the user's job, or a rival's version of it, rather than looking around. */
export const isRelevantCall = (call: GradedCall, rivals: ReadonlyArray<string> = []) => {
  if (ORIENTATION.has(call.tool)) return false;
  if (call.tool.startsWith("studio_") || rivals.includes(call.tool)) return true;
  if (WRITE_TOOLS.has(call.tool)) return true;
  return call.tool === "Bash" && DOING_SHELL.test(command(call.input));
};

const opensApp = (call: GradedCall, app: string, path: string | undefined) => {
  if (call.tool !== "studio_open_app") return false;
  const values = strings(call.input);
  const hasApp = values.some((value) => value.toLowerCase() === app.toLowerCase());
  const hasPath =
    path === undefined || values.some((value) => value === path || value.endsWith(`/${path}`));
  return hasApp && hasPath;
};

export const gradeStudio = (
  expect: StudioExpect | undefined,
  calls: ReadonlyArray<GradedCall>,
  text: string,
): ReadonlyArray<{ readonly check: string; readonly pass: boolean }> => {
  if (expect === undefined) return [];
  const checks: Array<{ readonly check: string; readonly pass: boolean }> = [];
  if (expect.opens !== undefined) {
    const { app, path } = expect.opens;
    const first = calls.find((call) => isRelevantCall(call, expect.rivals));
    const label = path === undefined ? app : `${app} ${path}`;
    checks.push({
      check: `studio.opens ${label}`,
      pass: first !== undefined && opensApp(first, app, path),
    });
    // Settled: a wrong first move cannot be undone by a later open.
    if (first !== undefined && !opensApp(first, app, path))
      checks.push({ check: `studio.firstRelevant ${first.tool}`, pass: false });
  }
  if (expect.none === true) {
    const used = calls.some(
      (call) =>
        call.tool.startsWith("studio_") ||
        strings(call.input).some((value) => STUDIO_TOOL.test(value)),
    );
    checks.push({ check: "studio.none", pass: !used && !STUDIO_TOOL.test(text) });
  }
  return checks;
};
