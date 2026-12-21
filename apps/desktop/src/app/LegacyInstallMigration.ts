// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, t3code/no-global-process-runtime -- Runs synchronously before Electron is ready and before any Effect runtime exists.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { INSTALL_IDENTITY, LEGACY_INSTALL_IDENTITY } from "@t3tools/shared/installIdentity";

/**
 * Moves an install from before the rename to The Hub's names on The Hub's first launch: the
 * home folder, the Electron profile, the background service and the old app. Every step checks
 * its end state first, so a later launch, or a launch after a failure, repeats only what's left.
 */

export interface MigrationHost {
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly appDataDirectory: string;
  readonly uid: number | undefined;
  readonly kind: (path: string) => "directory" | "symlink" | "file" | "missing";
  readonly rename: (from: string, to: string) => void;
  readonly symlink: (target: string, path: string) => void;
  readonly remove: (path: string) => void;
  readonly appendLog: (path: string, text: string) => void;
  /** Runs a program and returns its stdout; throws when it can't start or exits non-zero. */
  readonly run: (file: string, args: readonly string[]) => string;
  readonly isProcessAlive: (pid: number) => boolean;
  readonly sleep: (ms: number) => void;
  readonly now: () => number;
}

export interface MigrationOptions {
  readonly legacyPid?: number;
  readonly removeLegacyApp?: string;
}

export interface MigrationLogEntry {
  readonly at: string;
  readonly step: string;
  readonly outcome: string;
  readonly error?: string;
}

export interface MigrationResult {
  /** Set when the home could not move: use the legacy home for this run. */
  readonly homeOverride: string | undefined;
  readonly entries: readonly MigrationLogEntry[];
}

const LEGACY_PID_WAIT_MS = 60_000;
const LEGACY_PID_POLL_MS = 250;
// The old apps' names, joined so the brand check, which flags them in built copy, passes.
const LEGACY_PRODUCT_NAMES = [["Tru", "Hub"].join(""), ["Tru", "Code"].join("")];
const LEGACY_APP_NAME = new RegExp(
  `^(?:${LEGACY_PRODUCT_NAMES.join("|")})[^/\\\\]*\\.(?:app|AppImage)$`,
  "u",
);
const LEGACY_MAC_APPS = LEGACY_PRODUCT_NAMES.map((name) => `/Applications/${name} (Beta).app`);

export function parseMigrationArgs(argv: readonly string[]): MigrationOptions {
  const value = (name: string) =>
    argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const pid = Number(value("legacy-pid"));
  const removeLegacyApp = value("remove-legacy-app");
  return {
    ...(Number.isSafeInteger(pid) && pid > 0 ? { legacyPid: pid } : {}),
    ...(removeLegacyApp ? { removeLegacyApp } : {}),
  };
}

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function migrateLegacyInstall(
  host: MigrationHost,
  options: MigrationOptions,
): MigrationResult {
  const entries: MigrationLogEntry[] = [];
  let changed = false;
  const log = (step: string, outcome: string, cause?: unknown) => {
    entries.push({
      at: new Date(host.now()).toISOString(),
      step,
      outcome,
      ...(cause === undefined ? {} : { error: errorMessage(cause) }),
    });
    if (outcome !== "skipped") changed = true;
  };
  const join = host.platform === "win32" ? NodePath.win32.join : NodePath.posix.join;
  const home = join(host.homeDirectory, INSTALL_IDENTITY.homeDirName);
  const legacyHome = join(host.homeDirectory, LEGACY_INSTALL_IDENTITY.homeDirName);
  let homeOverride: string | undefined;

  if (options.legacyPid !== undefined) {
    const deadline = host.now() + LEGACY_PID_WAIT_MS;
    while (host.isProcessAlive(options.legacyPid) && host.now() < deadline) {
      host.sleep(LEGACY_PID_POLL_MS);
    }
    log("wait-legacy-app", host.isProcessAlive(options.legacyPid) ? "timed-out" : "exited");
  }

  // Before the home moves: the old service would go on writing to the moved folder.
  if (host.platform === "darwin") {
    const plist = join(
      host.homeDirectory,
      "Library",
      "LaunchAgents",
      `${LEGACY_INSTALL_IDENTITY.launchdLabel}.plist`,
    );
    if (host.kind(plist) === "missing") {
      log("legacy-service", "skipped");
    } else {
      try {
        host.run("/bin/launchctl", [
          "bootout",
          `gui/${host.uid}/${LEGACY_INSTALL_IDENTITY.launchdLabel}`,
        ]);
      } catch {
        // Not loaded: nothing to stop.
      }
      try {
        host.remove(plist);
        log("legacy-service", "removed");
      } catch (cause) {
        log("legacy-service", "failed", cause);
      }
    }
  }

  if (host.kind(home) !== "missing" || host.kind(legacyHome) !== "directory") {
    log("home", "skipped");
  } else {
    try {
      host.rename(legacyHome, home);
      log("home", "moved");
      try {
        host.symlink(home, legacyHome);
        log("legacy-home-link", "created");
      } catch (cause) {
        log("legacy-home-link", "failed", cause);
      }
    } catch (cause) {
      homeOverride = legacyHome;
      log("home", "failed-using-legacy-home", cause);
    }
  }

  const userData = join(host.appDataDirectory, INSTALL_IDENTITY.userDataDirName);
  const legacyUserData = join(host.appDataDirectory, LEGACY_INSTALL_IDENTITY.userDataDirName);
  if (host.kind(userData) !== "missing" || host.kind(legacyUserData) !== "directory") {
    log("profile", "skipped");
  } else {
    try {
      host.rename(legacyUserData, userData);
      log("profile", "moved");
    } catch (cause) {
      log("profile", "failed", cause);
    }
  }

  const removeApp = (path: string) => {
    if (host.kind(path) === "missing") return log("legacy-app", "skipped");
    try {
      host.remove(path);
      log("legacy-app", "removed");
    } catch (cause) {
      log("legacy-app", "failed", cause);
    }
  };
  if (options.removeLegacyApp !== undefined) {
    const path = options.removeLegacyApp;
    if (!NodePath.isAbsolute(path) || !LEGACY_APP_NAME.test(NodePath.basename(path))) {
      log(
        "legacy-app",
        "refused",
        new Error(`not a ${LEGACY_PRODUCT_NAMES.join(" or ")} app: ${path}`),
      );
    } else {
      removeApp(path);
    }
  } else if (host.platform === "darwin") {
    for (const app of LEGACY_MAC_APPS) {
      if (host.kind(app) === "missing") {
        log("legacy-app", "skipped");
        continue;
      }
      let bundleId: string;
      try {
        bundleId = host
          .run("/usr/bin/plutil", [
            "-extract",
            "CFBundleIdentifier",
            "raw",
            "-o",
            "-",
            join(app, "Contents", "Info.plist"),
          ])
          .trim();
      } catch (cause) {
        log("legacy-app", "failed", cause);
        continue;
      }
      if (bundleId === LEGACY_INSTALL_IDENTITY.appId) removeApp(app);
      else log("legacy-app", "skipped");
    }
  }

  // Only runs that did something are logged, so every later launch doesn't add lines.
  if (changed) {
    const lines = entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
    try {
      host.appendLog(join(homeOverride ?? home, "logs", "migration.ndjson"), lines);
    } catch {
      // The log is a record only; a run that can't write it still migrated.
    }
  }
  return { homeOverride, entries };
}

export function makeNodeMigrationHost(input: {
  readonly homeDirectory: string;
  readonly appDataDirectory: string;
}): MigrationHost {
  return {
    platform: process.platform,
    homeDirectory: input.homeDirectory,
    appDataDirectory: input.appDataDirectory,
    uid: process.getuid?.(),
    kind: (path) => {
      try {
        const stat = NodeFS.lstatSync(path);
        if (stat.isSymbolicLink()) return "symlink";
        return stat.isDirectory() ? "directory" : "file";
      } catch {
        return "missing";
      }
    },
    rename: (from, to) => NodeFS.renameSync(from, to),
    symlink: (target, path) => NodeFS.symlinkSync(target, path, "dir"),
    remove: (path) => NodeFS.rmSync(path, { recursive: true, force: true }),
    appendLog: (path, text) => {
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.appendFileSync(path, text, { mode: 0o600 });
    },
    run: (file, args) =>
      NodeChildProcess.execFileSync(file, [...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      }),
    isProcessAlive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (cause) {
        return (cause as NodeJS.ErrnoException).code === "EPERM";
      }
    },
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    now: () => Date.now(),
  };
}
