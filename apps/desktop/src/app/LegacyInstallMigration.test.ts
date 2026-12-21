import { describe, expect, it } from "@effect/vitest";

import {
  migrateLegacyInstall,
  parseMigrationArgs,
  type MigrationHost,
} from "./LegacyInstallMigration.ts";

const HOME = "/Users/alice";
const APP_DATA = "/Users/alice/Library/Application Support";
const PLIST = `${HOME}/Library/LaunchAgents/com.trulyfree.trucode.service.plist`;
const OLD_APP = "/Applications/TruHub (Beta).app";

function fakeHost(input: {
  readonly entries: Record<string, "directory" | "symlink" | "file">;
  readonly failRename?: (from: string) => boolean;
  readonly bundleIds?: Record<string, string>;
  readonly alivePolls?: number;
}) {
  const entries = new Map(Object.entries(input.entries));
  const commands: string[] = [];
  const logs = new Map<string, string>();
  let clock = 0;
  let alivePolls = input.alivePolls ?? 0;
  const under = (root: string) =>
    [...entries.keys()].filter((path) => path === root || path.startsWith(`${root}/`));
  const host: MigrationHost = {
    platform: "darwin",
    homeDirectory: HOME,
    appDataDirectory: APP_DATA,
    uid: 501,
    kind: (path) => entries.get(path) ?? "missing",
    rename: (from, to) => {
      if (input.failRename?.(from)) throw new Error("EXDEV: cross-device link not permitted");
      for (const path of under(from)) {
        entries.set(to + path.slice(from.length), entries.get(path)!);
        entries.delete(path);
      }
    },
    symlink: (_target, path) => void entries.set(path, "symlink"),
    remove: (path) => under(path).forEach((entry) => entries.delete(entry)),
    appendLog: (path, text) => {
      logs.set(path, (logs.get(path) ?? "") + text);
      entries.set(path, "file");
    },
    run: (file, args) => {
      commands.push([file, ...args].join(" "));
      if (file === "/usr/bin/plutil") {
        const id = input.bundleIds?.[args.at(-1)!];
        if (id === undefined) throw new Error("no such plist");
        return `${id}\n`;
      }
      return "";
    },
    isProcessAlive: () => alivePolls-- > 0,
    sleep: (ms) => void (clock += ms),
    now: () => clock,
  };
  return { host, entries, commands, logs };
}

const LEGACY_INSTALL = {
  [`${HOME}/.trucode`]: "directory",
  [`${HOME}/.trucode/userdata/statev2.sqlite`]: "file",
  [`${APP_DATA}/trucode`]: "directory",
  [`${APP_DATA}/trucode/Local Storage`]: "directory",
  [PLIST]: "file",
  [OLD_APP]: "directory",
} as const;

const logLines = (logs: Map<string, string>, path: string) =>
  (logs.get(path) ?? "")
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { step: string; outcome: string; error?: string });

describe("parseMigrationArgs", () => {
  it("reads the bridge's arguments and ignores the rest", () => {
    expect(
      parseMigrationArgs([
        "/app",
        "--legacy-pid=4242",
        "--remove-legacy-app=/Applications/TruHub (Beta).app",
      ]),
    ).toEqual({ legacyPid: 4242, removeLegacyApp: "/Applications/TruHub (Beta).app" });
    expect(parseMigrationArgs(["/app", "--legacy-pid=abc", "thehub://new"])).toEqual({});
  });
});

describe("migrateLegacyInstall", () => {
  it("does nothing and writes no log on a fresh install", () => {
    const { host, entries, commands, logs } = fakeHost({ entries: {} });
    const result = migrateLegacyInstall(host, {});
    expect(result.homeOverride).toBeUndefined();
    expect(result.entries.every((entry) => entry.outcome === "skipped")).toBe(true);
    expect(entries.size).toBe(0);
    expect(commands).toEqual([]);
    expect(logs.size).toBe(0);
  });

  it("moves the home, profile and service, and removes the old app", () => {
    const { host, entries, commands, logs } = fakeHost({
      entries: LEGACY_INSTALL,
      bundleIds: { [`${OLD_APP}/Contents/Info.plist`]: "com.trulyfree.trucode" },
      alivePolls: 3,
    });
    const result = migrateLegacyInstall(host, { legacyPid: 4242 });

    expect(result.homeOverride).toBeUndefined();
    expect(entries.get(`${HOME}/.thehub/userdata/statev2.sqlite`)).toBe("file");
    expect(entries.get(`${HOME}/.trucode`)).toBe("symlink");
    expect(entries.get(`${APP_DATA}/thehub/Local Storage`)).toBe("directory");
    expect(entries.has(`${APP_DATA}/trucode`)).toBe(false);
    expect(entries.has(PLIST)).toBe(false);
    expect(entries.has(OLD_APP)).toBe(false);
    expect(commands[0]).toBe("/bin/launchctl bootout gui/501/com.trulyfree.trucode.service");
    expect(
      logLines(logs, `${HOME}/.thehub/logs/migration.ndjson`).map(
        ({ step, outcome }) => `${step}:${outcome}`,
      ),
    ).toEqual([
      "wait-legacy-app:exited",
      "legacy-service:removed",
      "home:moved",
      "legacy-home-link:created",
      "profile:moved",
      "legacy-app:removed",
      "legacy-app:skipped",
    ]);
  });

  it("changes nothing and logs nothing when run again", () => {
    const { host, entries, logs } = fakeHost({
      entries: LEGACY_INSTALL,
      bundleIds: { [`${OLD_APP}/Contents/Info.plist`]: "com.trulyfree.trucode" },
    });
    migrateLegacyInstall(host, {});
    const after = new Map(entries);
    const logged = logs.get(`${HOME}/.thehub/logs/migration.ndjson`);

    const again = migrateLegacyInstall(host, {});
    expect(again.homeOverride).toBeUndefined();
    expect(entries).toEqual(after);
    expect(logs.get(`${HOME}/.thehub/logs/migration.ndjson`)).toBe(logged);
  });

  it("leaves both homes and profiles alone when The Hub's already exist", () => {
    const { host, entries } = fakeHost({
      entries: {
        [`${HOME}/.trucode`]: "directory",
        [`${HOME}/.thehub`]: "directory",
        [`${APP_DATA}/trucode`]: "directory",
        [`${APP_DATA}/thehub`]: "directory",
      },
    });
    const before = new Map(entries);
    const result = migrateLegacyInstall(host, {});
    expect(result.homeOverride).toBeUndefined();
    expect(entries).toEqual(before);
  });

  it("keeps using the legacy home when it can't be moved", () => {
    const { host, entries, logs } = fakeHost({
      entries: LEGACY_INSTALL,
      failRename: (from) => from === `${HOME}/.trucode`,
    });
    const result = migrateLegacyInstall(host, {});

    expect(result.homeOverride).toBe(`${HOME}/.trucode`);
    expect(entries.get(`${HOME}/.trucode`)).toBe("directory");
    expect(entries.has(`${HOME}/.thehub`)).toBe(false);
    // The profile is independent of the home, so it still moves.
    expect(entries.get(`${APP_DATA}/thehub`)).toBe("directory");
    const home = logLines(logs, `${HOME}/.trucode/logs/migration.ndjson`).find(
      (entry) => entry.step === "home",
    );
    expect(home).toEqual(
      expect.objectContaining({
        outcome: "failed-using-legacy-home",
        error: "EXDEV: cross-device link not permitted",
      }),
    );
  });

  it("removes only a named TruHub or TruCode app, and only apps with the old bundle id", () => {
    const named = fakeHost({ entries: { "/opt/TruHub-x86_64.AppImage": "file" } });
    migrateLegacyInstall(
      { ...named.host, platform: "linux" },
      { removeLegacyApp: "/opt/TruHub-x86_64.AppImage" },
    );
    expect(named.entries.has("/opt/TruHub-x86_64.AppImage")).toBe(false);

    const other = fakeHost({ entries: { "/Applications/Safari.app": "directory" } });
    migrateLegacyInstall(other.host, { removeLegacyApp: "/Applications/Safari.app" });
    expect(other.entries.has("/Applications/Safari.app")).toBe(true);

    const foreign = fakeHost({
      entries: { [OLD_APP]: "directory" },
      bundleIds: { [`${OLD_APP}/Contents/Info.plist`]: "com.example.other" },
    });
    migrateLegacyInstall(foreign.host, {});
    expect(foreign.entries.has(OLD_APP)).toBe(true);
  });

  it("stops waiting for the old app after a minute", () => {
    const { host, logs } = fakeHost({ entries: LEGACY_INSTALL, alivePolls: Infinity });
    migrateLegacyInstall(host, { legacyPid: 4242 });
    expect(host.now()).toBe(60_000);
    expect(logLines(logs, `${HOME}/.thehub/logs/migration.ndjson`)[0]).toEqual(
      expect.objectContaining({ step: "wait-legacy-app", outcome: "timed-out" }),
    );
  });
});
