const GiB = 1024 ** 3;

/** What one check, test run or build is expected to grow to. */
const RUN_RESERVE_BYTES = 4 * GiB;
/** Left free for everything that is not a queued run. */
const KEEP_FREE_SHARE = 0.2;
/** A run going this long, such as a test run left in watch mode, no longer takes a place. */
const PLACE_HELD_MS = 30 * 60_000;
const LONGEST_WAIT_MS = 10 * 60_000;
const OVERDUE_SPACING_MS = 5 * 60_000;

export type CommandClass =
  /** Waits for its turn, with everything it starts. */
  | { readonly kind: "heavy"; readonly label: string }
  /** A server or watcher: it never ends, so neither it nor what it starts waits or takes a place. */
  | { readonly kind: "long-running" }
  /** `replaceable`: a shell can become the command it runs, under the same pid. */
  | { readonly kind: "other"; readonly replaceable: boolean };

const OTHER: CommandClass = { kind: "other", replaceable: false };
const LONG_RUNNING: CommandClass = { kind: "long-running" };
const heavy = (...words: ReadonlyArray<string | undefined>): CommandClass => ({
  kind: "heavy",
  // Only words matched as a program, subcommand or script name get here, never other arguments.
  label: words
    .filter((word) => word !== undefined && word !== "")
    .join(" ")
    .slice(0, 80),
});

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh"]);
const RUNTIMES = new Set(["node", "bun", "deno", "tsx"]);
const PACKAGE_MANAGERS = new Set(["vp", "vpr", "npm", "pnpm", "yarn", "bun"]);
const PACKAGE_EXECUTORS = new Set(["npx", "bunx", "pnpx", "vpx"]);
const HEAVY_TOOLS = new Set([
  "vitest",
  "jest",
  "knip",
  "tsc",
  "tsgo",
  "effect-tsgo",
  "vue-tsc",
  "eslint",
  "oxlint",
  "tsdown",
  "tsup",
  "webpack",
  "rollup",
  "electron-builder",
  "xcodebuild",
  "gradle",
  "gradlew",
  "mvn",
  "make",
  "ninja",
  "pytest",
  "tox",
]);
const HEAVY_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  cargo: new Set(["build", "b", "test", "t", "check", "c", "clippy", "nextest", "install", "doc"]),
  go: new Set(["build", "test", "vet", "install"]),
  swift: new Set(["build", "test"]),
  dotnet: new Set(["build", "test", "publish", "restore"]),
  playwright: new Set(["test", "install"]),
  cypress: new Set(["run"]),
  astro: new Set(["build", "check"]),
  next: new Set(["build"]),
  vite: new Set(["build"]),
  pod: new Set(["install", "update"]),
};
const HEAVY_PACKAGE_COMMANDS = new Set([
  "test",
  "t",
  "check",
  "lint",
  "build",
  "pack",
  "install",
  "i",
  "ci",
  "add",
  "update",
  "up",
  "dedupe",
]);
const LONG_RUNNING_WORDS = new Set(["dev", "start", "serve", "watch", "preview"]);
const HEAVY_SCRIPT_WORDS = new Set([
  "test",
  "tests",
  "e2e",
  "check",
  "lint",
  "knip",
  "typecheck",
  "tsc",
  "build",
  "i18n",
]);
const FLAGS_WITH_VALUE = new Set(["-C", "--dir", "--cwd", "--prefix", "-F", "--filter"]);
const WATCH_FLAGS = new Set(["--watch", "--watch=true", "--watchAll", "--ui"]);

const programName = (path: string) =>
  path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/\.(?:[cm]?[jt]s|exe)$/, "")
    // A login shell's own name starts with a dash.
    .replace(/^-/, "");

function positionals(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const found: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") return [...found, ...args.slice(index + 1)];
    if (FLAGS_WITH_VALUE.has(arg)) index++;
    else if (!arg.startsWith("-")) found.push(arg);
  }
  return found;
}

function classifyScript(name: string, ...before: ReadonlyArray<string>): CommandClass {
  // Workspace task runners take `package#task`.
  const words = name.slice(name.lastIndexOf("#") + 1).split(/[:_.-]/);
  if (words.some((word) => LONG_RUNNING_WORDS.has(word))) return LONG_RUNNING;
  return words.some((word) => HEAVY_SCRIPT_WORDS.has(word)) ? heavy(...before, name) : OTHER;
}

function classifyPackageManager(program: string, args: ReadonlyArray<string>): CommandClass {
  const [command, ...rest] = positionals(args);
  if (command === "env") {
    const separator = args.indexOf("--");
    return separator < 0 ? OTHER : classifyCommand(args.slice(separator + 1));
  }
  if (command === undefined) return program === "yarn" ? heavy("yarn", "install") : OTHER;
  if (program === "vpr") return classifyScript(command, "vpr");
  if (command === "run" || command === "run-script") {
    return rest[0] === undefined ? OTHER : classifyScript(rest[0], program, "run");
  }
  if (command === "exec" || command === "dlx" || command === "x") {
    return classifyCommand(args.slice(args.indexOf(command) + 1).filter((arg) => arg !== "--"));
  }
  if (LONG_RUNNING_WORDS.has(command)) return LONG_RUNNING;
  if (HEAVY_PACKAGE_COMMANDS.has(command)) return heavy(program, command);
  // npm needs `run`; the others also take a script name directly.
  return program === "npm" ? OTHER : classifyScript(command, program);
}

/** What a process is for, from its argument list. */
export function classifyCommand(args: ReadonlyArray<string>): CommandClass {
  const [path, ...rest] = args;
  if (path === undefined) return OTHER;
  const program = programName(path);
  if (SHELLS.has(program)) return { kind: "other", replaceable: true };
  if (rest.some((arg) => arg === "--help" || arg === "-h" || arg === "--version")) return OTHER;
  if (rest.some((arg) => WATCH_FLAGS.has(arg))) return LONG_RUNNING;
  if (PACKAGE_MANAGERS.has(program) && !(program === "bun" && /[./]/.test(rest[0] ?? ""))) {
    return classifyPackageManager(program, rest);
  }
  if (PACKAGE_EXECUTORS.has(program)) {
    const tool = rest.findIndex((arg) => !arg.startsWith("-"));
    return tool < 0 ? OTHER : classifyCommand(rest.slice(tool));
  }
  if (RUNTIMES.has(program)) {
    const script = rest.findIndex((arg) => /\.[cm]?[jt]s$|\/\.bin\/|\/bin\//.test(arg));
    if (script < 0) return OTHER;
    const path = rest[script]!;
    const tool = classifyCommand([path, ...rest.slice(script + 1)]);
    if (tool.kind !== "other") return tool;
    return /(?:^|\/)scripts\/[^/]+$/.test(path) ? classifyScript(programName(path)) : OTHER;
  }
  if (/^python[\d.]*$/i.test(program)) {
    return rest[0] === "-m" ? classifyCommand(rest.slice(1)) : OTHER;
  }
  const [subcommand] = positionals(rest);
  if (HEAVY_TOOLS.has(program)) {
    const watches = (program === "tsc" || program === "tsgo") && rest.includes("-w");
    return watches ? LONG_RUNNING : heavy(program);
  }
  if (program === "turbo" || program === "nx") {
    const task = positionals(rest).find((word) => word !== "run" && word !== "run-many");
    return task === undefined ? OTHER : classifyScript(task, program);
  }
  if (program.startsWith("scip-")) return heavy(program);
  if (subcommand !== undefined && HEAVY_SUBCOMMANDS[program]?.has(subcommand)) {
    return heavy(program, subcommand);
  }
  return subcommand !== undefined && LONG_RUNNING_WORDS.has(subcommand) ? LONG_RUNNING : OTHER;
}

export interface HostMemory {
  readonly totalBytes: number;
  readonly availableBytes: number;
  /** The kernel reports memory pressure. */
  readonly pressured: boolean;
}

export interface QueuedRun {
  readonly id: string;
  /** Since when it runs; null while it waits. */
  readonly runningSince: number | null;
  readonly queuedAt: number;
  readonly memoryBytes: number;
}

/** How many runs share the cores: each one starts several workers of its own. */
export const runPlaces = (cores: number) => Math.max(1, Math.floor(cores / 6));

/**
 * The waiting runs to start now, oldest first. With nothing running one always starts, so the
 * queue moves however little memory is free.
 */
export function runsToStart(input: {
  readonly now: number;
  readonly cores: number;
  readonly memory: HostMemory;
  readonly runs: ReadonlyArray<QueuedRun>;
  readonly lastStartedAt: number;
}): ReadonlyArray<string> {
  const { now, memory } = input;
  const running = input.runs.filter(
    (run) => run.runningSince !== null && now - run.runningSince < PLACE_HELD_MS,
  );
  let taken = running.length;
  // Memory a young run has yet to claim still reads as available.
  let spare =
    memory.availableBytes -
    memory.totalBytes * KEEP_FREE_SHARE -
    running.reduce((sum, run) => sum + Math.max(0, RUN_RESERVE_BYTES - run.memoryBytes), 0);
  let lastStartedAt = input.lastStartedAt;
  const start: string[] = [];
  const waiting = input.runs
    .filter((run) => run.runningSince === null)
    .toSorted((a, b) => a.queuedAt - b.queuedAt);
  for (const run of waiting) {
    const fits = taken < runPlaces(input.cores) && !memory.pressured && spare >= RUN_RESERVE_BYTES;
    // A running command can itself wait for something a held one has, such as a lock file.
    const overdue =
      now - run.queuedAt >= LONGEST_WAIT_MS && now - lastStartedAt >= OVERDUE_SPACING_MS;
    if (taken > 0 && !fits && !overdue) break;
    start.push(run.id);
    taken++;
    spare -= RUN_RESERVE_BYTES;
    lastStartedAt = now;
  }
  return start;
}
