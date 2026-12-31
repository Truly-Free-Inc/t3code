import { matchingPeople, pingDirectory } from "@t3tools/client-runtime/state/ping-directory";
import { pingQuiet } from "@t3tools/client-runtime/state/ping-notify";
import {
  parsePingSearch,
  pingConversations,
  pingSearchChoices,
  pingSuggestions,
  pingSwitcherPeople,
  rankPingTargets,
  replacePingChips,
} from "@t3tools/client-runtime/state/ping-search";
import {
  EMPTY_LAYOUT,
  isPingRowUnread,
  pingActivity,
  pingScope,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { pingInbox } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayPersonCard } from "@t3tools/contracts/teamRelayPeople";
import { pingKeywordMatcher } from "@t3tools/shared/pingKeywords";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { M } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchHardwareKeyboardCommand,
  registerHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.logic.ts";
import { buildNitroPingList, type NitroPingFlags } from "./pingNitroInbox.ts";
import {
  formatPingQuietLabel,
  initialPingSearchQuery,
  locateConversationMessage,
  matchedPingKeywords,
  shouldUseServerPingSearch,
} from "./pingRound3.logic.ts";
import {
  applySyncedMutedOverrides,
  createImportedScopesStore,
  nitroSyncedInboxRows,
  runOneTimeMutesImport,
  runOneTimeSidebarImport,
} from "./pingSidebarStorage.logic.ts";

const ME = "a".repeat(64);
const ALICE = "b".repeat(64);
const BOB = "c".repeat(64);
const NOW_MS = Date.UTC(2026, 5, 10, 15, 0, 0); // Wed 15:00 UTC
const NOW_SEC = Math.floor(NOW_MS / 1000);

const stubM = ((message: unknown) => {
  if (typeof message === "string") return message;
  if (message && typeof message === "object") {
    if ("msg" in message) return String((message as { msg: unknown }).msg);
    if ("content" in message && Array.isArray((message as { content: unknown }).content)) {
      return (message as { content: unknown[] }).content.map(String).join("");
    }
    return JSON.stringify(message);
  }
  return String(message ?? "");
}) as unknown as M;

const ALL_FLAGS_OFF: NitroPingFlags = {
  sidebar: false,
  activity: false,
  threads: false,
  later: false,
  drafts: false,
  scheduledSend: false,
  files: false,
  linkPreviews: false,
  shortcuts: false,
  emoji: false,
  huddles: false,
  search: false,
  directory: false,
  notifications: false,
};

function makeCard(input: {
  readonly pubkey: string;
  readonly name: string;
  readonly department: string;
  readonly title: string;
}): TeamRelayPersonCard {
  return {
    pubkey: input.pubkey,
    name: input.name,
    preferredName: null,
    pronouns: null,
    pronunciation: null,
    title: input.title,
    department: { name: input.department },
    manager: null,
    timeZone: null,
    avatarUrl: null,
    email: null,
    workPhone: null,
    mobilePhone: null,
    hireDate: null,
    location: null,
    aboutMe: null,
    links: [],
    directReportsCount: 0,
    status: null,
  };
}

function makeOverview(): TeamRelayChatOverview {
  return {
    me: ME,
    confidentialMode: true,
    activityKnown: true,
    people: [
      { pubkey: ME, displayName: "Me" },
      { pubkey: ALICE, displayName: "Alice Adams" },
      { pubkey: BOB, displayName: "Bob Brown" },
    ],
    channels: [
      {
        groupId: "general",
        name: "general",
        kind: "public",
        member: true,
        members: [ME, ALICE, BOB],
        lastActivityAt: NOW_SEC - 60,
        unreadCount: 3,
        mentionCount: 1,
      },
      {
        groupId: "eng",
        name: "engineering",
        kind: "public",
        member: true,
        members: [ME, ALICE],
        lastActivityAt: NOW_SEC - 120,
        unreadCount: 0,
        mentionCount: 0,
      },
    ],
    confidentialPeers: [{ peer: BOB, lastActivityAt: NOW_SEC - 300 }],
  };
}

describe("Ping Round 3: Search filters and chips", () => {
  it("pre-populates the current channel token and parses shared search filters", () => {
    const overview = makeOverview();
    expect(initialPingSearchQuery({ overview, currentGroupId: "general" })).toBe("in:#general ");
    expect(
      initialPingSearchQuery({ overview, currentGroupId: "general", initialQuery: "release" }),
    ).toBe("release");

    const choices = pingSearchChoices(overview);
    const parsed = parsePingSearch(
      'from:"Alice Adams" in:#general after:2026-06-01 has:file is:thread deploy',
      choices,
    );
    expect(parsed.input).toMatchObject({
      query: "deploy",
      authors: [ALICE],
      groupIds: ["general"],
      has: ["file"],
      thread: true,
    });
    expect(parsed.chips.every((chip) => chip.valid)).toBe(true);

    const replaced = replacePingChips("on:2026-06-01 deploy", [], "after:2026-06-02");
    expect(replaced).toContain("after:2026-06-02");
    const fromParsed = parsePingSearch("from:@ali", choices);
    expect(
      pingSuggestions("from:@ali", choices, fromParsed.chips, "2026-06-10").length,
    ).toBeGreaterThan(0);
    const inParsed = parsePingSearch("in:#gen", choices);
    expect(
      pingSuggestions("in:#gen", choices, inParsed.chips, "2026-06-10").length,
    ).toBeGreaterThan(0);

    // Confidential DMs (groupId === null) must stay on local phone search, never hit server (C3).
    expect(shouldUseServerPingSearch(true, null)).toBe(false);
    expect(shouldUseServerPingSearch(true, "general")).toBe(true);
    expect(shouldUseServerPingSearch(false, "general")).toBe(false);
  });

  it("locates a thread reply both from channel view and when already inside the thread (C6)", () => {
    const merged = [
      {
        kind: "message" as const,
        id: "root-1",
        message: {
          id: "root-1",
          author: ALICE,
          content: "Thread starter",
          createdAt: NOW_SEC - 60,
          edited: false,
          attachments: [],
        },
      },
      {
        kind: "message" as const,
        id: "reply-1",
        message: {
          id: "reply-1",
          author: BOB,
          content: "Thread reply",
          createdAt: NOW_SEC - 30,
          edited: false,
          attachments: [],
          rootId: "root-1",
        },
      },
    ];
    expect(locateConversationMessage(merged, null, "reply-1")).toEqual({
      _tag: "thread",
      rootId: "root-1",
    });
    expect(locateConversationMessage(merged, "root-1", "reply-1")).toEqual({
      _tag: "channel",
    });
    expect(locateConversationMessage(merged, "root-1", "missing")).toBeNull();
  });

  it("extracts deduplicated matched keywords via shared pingKeywordMatcher (C8)", () => {
    const matcher = pingKeywordMatcher(["deploy", "outage"]);
    expect(matchedPingKeywords("Ready to deploy after DEPLOY fixes outage", matcher)).toEqual([
      "deploy",
      "outage",
    ]);
    expect(matchedPingKeywords("No matches here", matcher)).toEqual([]);
  });
});

describe("Ping Round 3: People directory filters", () => {
  it("filters people by department, title, and query using TruSphere cards", () => {
    const overview = makeOverview();
    const cards: ReadonlyArray<TeamRelayPersonCard> = [
      makeCard({
        pubkey: ALICE,
        name: "Alice Adams",
        department: "Engineering",
        title: "Staff Engineer",
      }),
      makeCard({
        pubkey: BOB,
        name: "Bob Brown",
        department: "Design",
        title: "Product Designer",
      }),
    ];

    const directory = pingDirectory(overview, cards);
    expect(directory.departments).toEqual(["Design", "Engineering"]);
    expect(directory.titles).toEqual(["Product Designer", "Staff Engineer"]);

    const engMatches = matchingPeople(directory, "", "Engineering", "");
    expect(engMatches.map((entry) => entry.pubkey)).toEqual([ALICE]);

    const titleMatches = matchingPeople(directory, "brown", "", "Product Designer");
    expect(titleMatches.map((entry) => entry.pubkey)).toEqual([BOB]);
  });
});

describe("Ping Round 3: Quick switcher and hardware keyboard command", () => {
  it("ranks recent destinations and typo-tolerant matches via rankPingTargets", () => {
    const overview = makeOverview();
    const convs = pingConversations(overview).map((c) => ({
      key: c.key,
      title: c.title,
      subtitle: "",
    }));
    const people = pingSwitcherPeople(overview).map((p) => ({
      key: `p:${p.pubkey}`,
      title: p.displayName,
      subtitle: "",
    }));
    const targets = [...convs, ...people];

    const recentFirst = rankPingTargets(targets, "", ["g:eng"]);
    expect(recentFirst[0]?.key).toBe("g:eng");

    const typoMatch = rankPingTargets(targets, "engneering", []);
    expect(typoMatch[0]?.key).toBe("g:eng");
  });

  it("dispatches the pingSwitcher hardware keyboard command", () => {
    const received: string[] = [];
    const unregister = registerHardwareKeyboardCommand(["pingSwitcher"], (command) => {
      received.push(command);
      return true;
    });
    try {
      expect(dispatchHardwareKeyboardCommand("pingSwitcher")).toBe(true);
      expect(received).toEqual(["pingSwitcher"]);
    } finally {
      unregister();
    }
  });
});

describe("Ping Round 3: Notifications settings, mutes-only import, and unread counts", () => {
  it("imports only this account's mutes when notifications is on alone without marking sidebar imported", async () => {
    const overview = makeOverview();
    let mutesJson: string | null = null;
    let sidebarJson: string | null = null;
    const mutesStore = createImportedScopesStore({
      read: () => mutesJson,
      write: async (json) => {
        mutesJson = json;
      },
    });
    const sidebarStore = createImportedScopesStore({
      read: () => sidebarJson,
      write: async (json) => {
        sidebarJson = json;
      },
    });

    const sentMuteChanges: Array<ReadonlyArray<{ readonly id: string; readonly value: unknown }>> =
      [];
    const existingEntries: PingStateEntries<"sidebar"> = {
      "mute:g:eng": { id: "mute:g:eng", value: { muted: true }, updatedAt: 100 },
    };

    const muteResult = await runOneTimeMutesImport({
      scope: "env-1:me",
      entries: existingEntries,
      notifyOverrides: {
        "g:general": "nothing",
        "g:eng": "nothing",
        "g:other-account": "nothing",
      },
      overview,
      store: mutesStore,
      inFlight: new Set(),
      sendImport: async (changes) => {
        sentMuteChanges.push(changes);
        return { ok: true };
      },
    });

    expect(muteResult).toBe("imported");
    expect(sentMuteChanges).toHaveLength(1);
    expect(sentMuteChanges[0]?.map((c) => c.id)).toEqual(["mute:g:general"]);
    expect(mutesStore.has("env-1:me")).toBe(true);
    // Turning `sidebar` on later must still import custom sections & stars.
    expect(sidebarStore.has("env-1:me")).toBe(false);

    const sidebarChanges: Array<ReadonlyArray<{ readonly id: string; readonly value: unknown }>> =
      [];
    const sidebarResult = await runOneTimeSidebarImport({
      scope: "env-1:me",
      entries: existingEntries,
      deviceLayout: {
        ...EMPTY_LAYOUT,
        pinnedConversations: ["g:general"],
      },
      notifyOverrides: { "g:general": "nothing" },
      overview,
      store: sidebarStore,
      inFlight: new Set(),
      sendImport: async (changes) => {
        sidebarChanges.push(changes);
        return { ok: true };
      },
    });
    expect(sidebarResult).toBe("imported");
    expect(sidebarChanges[0]?.some((c) => c.id === "star:g:general")).toBe(true);
  });

  it("formats quiet labels for pause and schedule via shared pingQuiet", () => {
    const pausedPrefs = { pausedUntil: NOW_MS + 30 * 60_000, keywords: [] };
    expect(pingQuiet(pausedPrefs, NOW_MS)?._tag).toBe("paused");
    expect(formatPingQuietLabel(pausedPrefs, NOW_MS, stubM)).toContain("Paused until");

    const schedulePrefs = {
      schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "12:00", timeZone: "UTC" },
      keywords: [],
    };
    expect(pingQuiet(schedulePrefs, NOW_MS)?._tag).toBe("schedule");
    expect(formatPingQuietLabel(schedulePrefs, NOW_MS, stubM)).toBe(
      "Outside your notification schedule",
    );

    expect(formatPingQuietLabel({ keywords: [] }, NOW_MS, stubM)).toBeNull();
  });

  it("keeps muted mentions in Unreads while excluding plain muted unreads (C4)", () => {
    const overview: TeamRelayChatOverview = {
      ...makeOverview(),
      channels: [
        {
          groupId: "general",
          name: "general",
          kind: "public",
          member: true,
          members: [ME, ALICE, BOB],
          lastActivityAt: NOW_SEC - 60,
          unreadCount: 3,
          mentionCount: 1,
        },
        {
          groupId: "eng",
          name: "engineering",
          kind: "public",
          member: true,
          members: [ME, ALICE],
          lastActivityAt: NOW_SEC - 120,
          unreadCount: 4,
          mentionCount: 0,
        },
      ],
    };
    const muted = new Map([
      ["g:general", true],
      ["g:eng", true],
    ]);
    const effectiveOverrides = applySyncedMutedOverrides({}, muted);
    const rawRows = pingInbox(
      overview,
      null,
      NOW_MS,
      { pinnedConversations: [], notifyOverrides: effectiveOverrides },
      "",
      "You",
      "Attachment",
    ).flatMap((group) => group.rows);

    const syncedRows = nitroSyncedInboxRows(overview, rawRows, {}, undefined, muted, null, true);
    const general = syncedRows.find((row) => row.key === "g:general");
    const eng = syncedRows.find((row) => row.key === "g:eng");
    expect(general?.muted).toBe(true);
    expect(general?.mutedMentions).toBe(true);
    expect(isPingRowUnread(general!)).toBe(true);
    expect(eng?.muted).toBe(true);
    expect(isPingRowUnread(eng!)).toBe(false);

    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-r3-mute", ME)));
    const list = buildNitroPingList({
      rows: syncedRows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: { ...ALL_FLAGS_OFF, notifications: true },
      isOrgAdmin: false,
      filter: "all",
      query: "",
      now: NOW_MS,
      revealed: new Set(),
      activity,
      recent: activity.read(),
      m: stubM,
      setFilter: () => undefined,
      change: () => undefined,
      editor: null,
      edit: () => undefined,
      directory: () => undefined,
      mute: () => undefined,
      markAllRead: () => undefined,
      openEmojiAdmin: () => undefined,
    });
    expect(list.actions.find((action) => action.id === "unread")?.title).toBe("Unreads · 1");
  });
});

describe("buildNitroPingList Round 3 flags", () => {
  it("normalizes people-directory back to all when off and exposes Round 3 entries when on", () => {
    const overview = makeOverview();
    const rows = pingInbox(
      overview,
      null,
      NOW_MS,
      { pinnedConversations: [], notifyOverrides: {} },
      "",
      "You",
      "Attachment",
    ).flatMap((group) => group.rows);
    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-r3", ME)));

    const offList = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: ALL_FLAGS_OFF,
      isOrgAdmin: false,
      filter: "people-directory",
      query: "",
      now: NOW_MS,
      revealed: new Set(),
      activity,
      recent: activity.read(),
      m: stubM,
      setFilter: () => undefined,
      change: () => undefined,
      editor: null,
      edit: () => undefined,
      directory: () => undefined,
      mute: () => undefined,
      markAllRead: () => undefined,
      openEmojiAdmin: () => undefined,
    });
    expect(offList.filter).toBe("all");
    expect(offList.activeCustomView).toBeNull();

    const openSearch = vi.fn();
    const openSwitcher = vi.fn();
    const openNotifySettings = vi.fn();
    const onList = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: {
        ...ALL_FLAGS_OFF,
        search: true,
        directory: true,
        notifications: true,
      },
      isOrgAdmin: false,
      filter: "people-directory",
      query: "",
      now: NOW_MS,
      revealed: new Set(),
      activity,
      recent: activity.read(),
      m: stubM,
      setFilter: () => undefined,
      change: () => undefined,
      editor: null,
      edit: () => undefined,
      directory: () => undefined,
      mute: () => undefined,
      markAllRead: () => undefined,
      openEmojiAdmin: () => undefined,
      openSearch,
      openSwitcher,
      openNotifySettings,
    });

    expect(onList.activeCustomView).toBe("people-directory");
    expect(onList.actions.some((a) => a.id === "people-directory")).toBe(true);
    expect(onList.actions.some((a) => a.id === "search-messages")).toBe(true);
    expect(onList.actions.some((a) => a.id === "switcher")).toBe(true);
    expect(onList.actions.some((a) => a.id === "notify-settings")).toBe(true);

    onList.actions.find((a) => a.id === "search-messages")?.select();
    onList.actions.find((a) => a.id === "switcher")?.select();
    onList.actions.find((a) => a.id === "notify-settings")?.select();
    expect(openSearch).toHaveBeenCalledTimes(1);
    expect(openSwitcher).toHaveBeenCalledTimes(1);
    expect(openNotifySettings).toHaveBeenCalledTimes(1);
  });
});
