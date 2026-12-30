import {
  PingStateUpdate,
  type PingSidebarPrefs,
  type PingStateEntries,
  type PingStateEntry,
} from "@t3tools/contracts/pingState";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_LAYOUT,
  groupPingRows,
  moveConversation,
  nextPingRow,
  removeSection,
  reorderSection,
  saveSection,
  toggleSection,
  type PingSidebarItem,
  type PingSidebarSettings,
  type PingSidebarView,
} from "./pingSidebar.ts";
import {
  importChanges,
  layoutChanges,
  mutedChange,
  placeConversation,
  prefsChange,
  readPingSidebar,
  sectionSettingsChange,
  sortChanges,
  type PingSidebarChanges,
} from "./pingSidebarDocument.ts";

type Entries = PingStateEntries<"sidebar">;

const encodeUpdate = Schema.encodeUnknownSync(PingStateUpdate);

const DAY = 86_400;
const NOW_SECONDS = 1_000 * DAY;
const NOW = NOW_SECONDS * 1000;

const row = (key: string, patch: Partial<PingSidebarItem> = {}): PingSidebarItem => ({
  key: `g:${key}`,
  title: key,
  section: "channels",
  muted: false,
  unreadCount: 0,
  mentionCount: 0,
  lastActivityAt: NOW_SECONDS - 100 * DAY,
  ...patch,
});

const settings = (
  prefs: Partial<PingSidebarPrefs>,
  sections: PingSidebarSettings["sections"] = new Map(),
): PingSidebarSettings => ({
  prefs: { hideInactiveDays: "never", unreadOnly: false, showMuted: true, ...prefs },
  sections,
  placed: new Map(),
  muted: new Map(),
});

const group = (
  rows: ReadonlyArray<PingSidebarItem>,
  view: Omit<PingSidebarView, "now">,
  layout = EMPTY_LAYOUT,
  selected: string | null = null,
) => groupPingRows(rows, layout, { searching: false, selected, view: { ...view, now: NOW } });

const keys = (sections: ReturnType<typeof group>, id = "channels") =>
  sections.find((section) => section.id === id)?.rows.map((entry) => entry.key.slice(2));

/** The server's part: checks the update as it arrives and stamps each entry. */
function apply(entries: Entries, changes: PingSidebarChanges): Entries {
  encodeUpdate({ doc: "sidebar", changes });
  const next: Record<string, PingStateEntry<"sidebar">> = { ...entries };
  for (const { id, value } of changes)
    next[id] = { id, value, updatedAt: 1 } as PingStateEntry<"sidebar">;
  return next;
}

describe("hiding inactive conversations", () => {
  const rows = [
    row("quiet"),
    row("edge", { lastActivityAt: NOW_SECONDS - 30 * DAY }),
    row("unknown", { lastActivityAt: 0 }),
    row("unread", { unreadCount: 1 }),
    row("mention", { mentionCount: 1 }),
    row("live", { fresh: true }),
    row("selected"),
    row("beside"),
    row("draft"),
    row("starred"),
  ];
  const layout = moveConversation(EMPTY_LAYOUT, "g:starred", "pinned");
  const view = {
    settings: settings({ hideInactiveDays: 30 }),
    open: new Set(["g:beside"]),
    drafts: new Set(["g:draft"]),
  };

  it("hides only the quiet ones nobody is waiting on, and says how many", () => {
    const sections = group(rows, view, layout, "g:selected");
    expect(keys(sections)).toEqual([
      "edge",
      "unknown",
      "unread",
      "mention",
      "live",
      "selected",
      "beside",
      "draft",
    ]);
    expect(keys(sections, "pinned")).toEqual(["starred"]);
    expect(sections.find(({ id }) => id === "channels")).toMatchObject({ inactive: 1, count: 9 });
  });

  it("brings them back per section, and lets a section go its own way", () => {
    const shown = group(rows, { ...view, revealed: new Set(["channels"]) }, layout);
    expect(keys(shown)).toContain("quiet");
    expect(shown.find(({ id }) => id === "channels")).toMatchObject({ inactive: 2 });
    const dm = row("dm", { section: "dms" });
    const own = settings(
      { hideInactiveDays: 30 },
      new Map([
        ["channels", { hideInactiveDays: "never" as const }],
        ["dms", { hideInactiveDays: "default" as const }],
      ]),
    );
    const sections = group([row("quiet"), dm], { settings: own });
    expect(keys(sections)).toEqual(["quiet"]);
    expect(sections.find(({ id }) => id === "dms")).toMatchObject({ rows: [], inactive: 1 });
  });
});

describe("sorting and filtering", () => {
  const rows = [
    row("b", { lastActivityAt: 30 }),
    row("c", { lastActivityAt: 10, unreadCount: 2 }),
    row("a", { lastActivityAt: 20 }),
    row("d", { lastActivityAt: 5, mentionCount: 1 }),
  ];
  it("sorts by the sidebar's choice unless the section has one", () => {
    expect(keys(group(rows, { settings: settings({}) }))).toEqual(["b", "c", "a", "d"]);
    expect(keys(group(rows, { settings: settings({ sort: "recent" }) }))).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);
    const own = new Map([["channels", { sort: "priority" as const }]]);
    expect(keys(group(rows, { settings: settings({ sort: "name" }, own) }))).toEqual([
      "d",
      "c",
      "b",
      "a",
    ]);
  });

  it("keeps a filtered section's heading only where the filter is its own", () => {
    const all = [...rows, row("dm", { section: "dms" }), row("muted", { muted: true })];
    const everywhere = group(all, { settings: settings({ unreadOnly: true }) }, undefined, "g:a");
    expect(everywhere.map(({ id }) => id)).toEqual(["channels"]);
    expect(keys(everywhere)).toEqual(["c", "a", "d"]);
    const own = new Map([["dms", { filter: "unread" as const }]]);
    expect(keys(group(all, { settings: settings({}, own) }), "dms")).toEqual([]);
    expect(keys(group(all, { settings: settings({ showMuted: false }) }), "muted")).toBeUndefined();
  });

  it("walks the rows as listed, and the unread ones round and round", () => {
    const sections = group(rows, { settings: settings({ sort: "name" }) });
    expect(nextPingRow(sections, "g:a", 1)?.key).toBe("g:b");
    expect(nextPingRow(sections, "g:d", 1)).toBeNull();
    expect(nextPingRow(sections, null, -1)?.key).toBe("g:d");
    expect(nextPingRow(sections, "g:d", 1, true)?.key).toBe("g:c");
    expect(nextPingRow(sections, "g:c", -1, true)?.key).toBe("g:d");
    expect(nextPingRow([{ rows: [row("a")] }], "g:a", 1, true)).toBeNull();
  });
});

describe("the synced sidebar", () => {
  const edit = (
    entries: Entries,
    change: (layout: typeof EMPTY_LAYOUT) => typeof EMPTY_LAYOUT,
  ): Entries => {
    const { layout } = readPingSidebar(entries);
    return apply(entries, layoutChanges(entries, layout, change(layout)));
  };

  it("holds every edit a layout can take", () => {
    let entries: Entries = {};
    expect(readPingSidebar(entries).layout).toEqual(EMPTY_LAYOUT);
    entries = edit(entries, (layout) => saveSection(layout, "work", "Work", "g:eng", "🚀"));
    entries = edit(entries, (layout) => saveSection(layout, "home", "Home", "g:pets"));
    entries = edit(entries, (layout) => saveSection(layout, "misc", "Misc"));
    entries = edit(entries, (layout) => moveConversation(layout, "g:ops", "pinned"));
    entries = edit(entries, (layout) => reorderSection(layout, "misc", -1));
    entries = edit(entries, (layout) => toggleSection(toggleSection(layout, "muted"), "work"));
    expect(readPingSidebar(entries).layout).toEqual({
      custom: [
        { id: "work", name: "Work", emoji: "🚀", keys: ["g:eng"] },
        { id: "misc", name: "Misc", keys: [] },
        { id: "home", name: "Home", keys: ["g:pets"] },
      ],
      collapsed: ["work"],
      pinnedConversations: ["g:ops"],
    });
    entries = edit(entries, (layout) => removeSection(layout, "work"));
    expect(readPingSidebar(entries).layout.custom.map(({ id }) => id)).toEqual(["misc", "home"]);
    expect(entries["conversation:g:eng"]?.value).toBeNull();
  });

  it("changes only what the edit touched, so another computer's change to the rest stays", () => {
    const start = edit({}, (layout) => saveSection(layout, "work", "Work", "g:eng"));
    const shown = readPingSidebar(start).layout;
    const renamed = edit(start, (layout) => saveSection(layout, "work", "Team"));
    const entries = apply(renamed, layoutChanges(renamed, shown, toggleSection(shown, "work")));
    expect(readPingSidebar(entries).layout).toMatchObject({
      custom: [{ name: "Team", keys: ["g:eng"] }],
      collapsed: ["work", "muted"],
    });
  });

  it("keeps a dragged order until a sort is chosen", () => {
    const rows = ["a", "b", "c", "d"].map((key) => row(key));
    const listed = (entries: Entries) =>
      keys(group(rows, { settings: readPingSidebar(entries).settings }));
    const place = (entries: Entries, key: string, above: string | null) =>
      apply(
        entries,
        placeConversation(
          entries,
          readPingSidebar(entries).layout,
          `g:${key}`,
          null,
          (listed(entries) ?? []).map((entry) => `g:${entry}`),
          above && `g:${above}`,
        ),
      );
    let entries = place({}, "c", "a");
    expect(listed(entries)).toEqual(["c", "a", "b", "d"]);
    entries = place(entries, "d", "a");
    entries = place(entries, "c", "b");
    expect(listed(entries)).toEqual(["d", "a", "c", "b"]);
    // Halving the gap runs out of numbers in the end; the order must still hold.
    for (let turn = 0; turn < 80; turn += 1) {
      const [, second, third] = listed(entries) ?? [];
      entries = place(entries, third!, second!);
      expect(listed(entries)?.slice(1, 3)).toEqual([third, second]);
    }
    expect(listed(apply(entries, sortChanges(entries, rows, null, "name")))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("keeps a conversation's mute and a section's settings through other edits", () => {
    let entries = apply({}, mutedChange({}, "g:eng", true));
    entries = apply(entries, prefsChange(entries, { hideInactiveDays: 14 }));
    entries = apply(entries, sectionSettingsChange(entries, "channels", { hideInactiveDays: 7 }));
    entries = edit(entries, (layout) => moveConversation(layout, "g:eng", "pinned"));
    entries = edit(entries, (layout) => toggleSection(layout, "channels"));
    const { settings: read } = readPingSidebar(entries);
    expect(read.muted.get("g:eng")).toBe(true);
    expect(read.prefs.hideInactiveDays).toBe(14);
    expect(read.sections.get("channels")).toMatchObject({ hideInactiveDays: 7, collapsed: true });
  });

  it("imports a device's layout without touching what is already there", () => {
    const device = toggleSection(
      moveConversation(
        saveSection(
          saveSection(
            saveSection(EMPTY_LAYOUT, "mine", "🎨 Design", "g:studio"),
            "gone",
            "Old",
            "g:old",
          ),
          "work-here",
          "work",
          "g:eng",
        ),
        "g:star",
        "pinned",
      ),
      "channels",
    );
    let entries = edit({}, (layout) => saveSection(layout, "work", "Work", "g:pets"));
    entries = apply(entries, mutedChange(entries, "g:star", false));
    entries = edit(entries, (layout) => saveSection(layout, "gone", "Old"));
    entries = edit(entries, (layout) => removeSection(layout, "gone"));

    const changes = importChanges(entries, device, ["g:loud"]);
    expect(changes.every((change) => change.expectedUpdatedAt === null)).toBe(true);
    const imported = apply(entries, changes);
    const { layout, settings: read } = readPingSidebar(imported);
    expect(layout).toEqual({
      custom: [
        { id: "work", name: "Work", keys: ["g:pets", "g:eng"] },
        { id: "mine", name: "Design", emoji: "🎨", keys: ["g:studio"] },
      ],
      collapsed: ["channels", "muted"],
      pinnedConversations: [],
    });
    expect(read.muted.get("g:loud")).toBe(true);
    expect(importChanges(imported, device, ["g:loud"])).toEqual([]);
  });
});
