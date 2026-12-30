import {
  EMPTY_LAYOUT,
  pingActivity,
  pingScope,
  type PingLayout,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { readPingSidebar } from "@t3tools/client-runtime/state/ping-sidebar-document";
import { pingInbox } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { MessagingConversationNotify } from "@t3tools/contracts/settings";
import type { TeamRelayChatMessage, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { M } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchHardwareKeyboardCommand,
  registerHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.logic.ts";
import { buildNitroPingList, type NitroPingFlags } from "./pingNitroInbox.ts";
import {
  applySyncedMutedOverrides,
  createImportedScopesStore,
  runOneTimeSidebarImport,
  threadFollowForMessage,
} from "./pingSidebarStorage.logic.ts";

const ME = "a".repeat(64);
const BOB = "b".repeat(64);
const NOW_MS = 1_750_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const DAY_SEC = 86_400;

const stubM = ((message: unknown) => {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "msg" in message) {
    return String((message as { msg: unknown }).msg);
  }
  return String(message ?? "");
}) as unknown as M;

const ALL_FLAGS_OFF: NitroPingFlags = {
  sidebar: false,
  activity: false,
  threads: false,
  files: false,
  shortcuts: false,
  emoji: false,
};

function makeOverview(): TeamRelayChatOverview {
  return {
    me: ME,
    confidentialMode: false,
    activityKnown: true,
    people: [
      { pubkey: ME, displayName: "Me" },
      { pubkey: BOB, displayName: "Bob" },
    ],
    channels: [
      {
        groupId: "general",
        name: "general",
        kind: "public",
        member: true,
        members: [ME, BOB],
        lastActivityAt: NOW_SEC - 60,
        unreadCount: 0,
        mentionCount: 0,
      },
      {
        groupId: "quiet",
        name: "quiet",
        kind: "public",
        member: true,
        members: [ME, BOB],
        lastActivityAt: NOW_SEC - 45 * DAY_SEC,
        unreadCount: 0,
        mentionCount: 0,
      },
      {
        groupId: "alerts",
        name: "alerts",
        kind: "public",
        member: true,
        members: [ME, BOB],
        lastActivityAt: NOW_SEC - 45 * DAY_SEC,
        unreadCount: 2,
        mentionCount: 1,
      },
    ],
    confidentialPeers: [],
  };
}

describe("applySyncedMutedOverrides", () => {
  it("returns device overrides untouched when synced mute map is absent (flag off)", () => {
    const device: Record<string, MessagingConversationNotify> = { "g:general": "nothing" };
    expect(applySyncedMutedOverrides(device, undefined)).toBe(device);
  });

  it("merges synced mute and unmute choices without mutating device overrides", () => {
    const device: Record<string, MessagingConversationNotify> = {
      "g:general": "nothing",
      "g:alerts": "all",
    };
    const synced = new Map<string, boolean>([
      ["g:general", false],
      ["g:quiet", true],
    ]);
    const merged = applySyncedMutedOverrides(device, synced);
    expect(merged).toEqual({ "g:alerts": "all", "g:quiet": "nothing" });
    expect(device).toEqual({ "g:general": "nothing", "g:alerts": "all" });
  });
});

describe("runOneTimeSidebarImport", () => {
  it("imports device sections, stars, and mutes once per account and preserves device data", async () => {
    let savedJson: string | null = null;
    const store = createImportedScopesStore({
      read: () => savedJson,
      write: async (json) => {
        savedJson = json;
      },
    });
    const inFlight = new Set<string>();
    const deviceLayout: PingLayout = {
      custom: [{ id: "sec-1", name: "Work", keys: ["g:general"] }],
      collapsed: ["muted"],
      pinnedConversations: ["g:alerts"],
    };
    const notifyOverrides: Record<string, MessagingConversationNotify> = {
      "g:quiet": "nothing",
    };
    const sent: Array<unknown> = [];

    const first = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides,
      conversationKeys: ["g:general", "g:quiet", "g:alerts"],
      store,
      inFlight,
      sendImport: async (changes) => {
        sent.push(changes);
        return { ok: true };
      },
    });

    expect(first).toBe("imported");
    expect(sent).toHaveLength(1);
    expect(savedJson).toContain(ME);
    // Device layout is never deleted or mutated.
    expect(deviceLayout.custom).toHaveLength(1);
    expect(deviceLayout.pinnedConversations).toEqual(["g:alerts"]);

    // Second call for the same scope is skipped.
    const second = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides,
      conversationKeys: ["g:general", "g:quiet", "g:alerts"],
      store,
      inFlight,
      sendImport: async (changes) => {
        sent.push(changes);
        return { ok: true };
      },
    });
    expect(second).toBe("skipped");
    expect(sent).toHaveLength(1);

    // Another account on the same phone still imports once.
    const otherAccount = await runOneTimeSidebarImport({
      scope: pingScope("env-1", BOB),
      entries: {},
      deviceLayout,
      notifyOverrides,
      conversationKeys: ["g:general", "g:quiet", "g:alerts"],
      store,
      inFlight,
      sendImport: async (changes) => {
        sent.push(changes);
        return { ok: true };
      },
    });
    expect(otherAccount).toBe("imported");
    expect(sent).toHaveLength(2);
  });

  it("retries after an unreachable failure without marking the scope imported", async () => {
    let savedJson: string | null = null;
    const store = createImportedScopesStore({
      read: () => savedJson,
      write: async (json) => {
        savedJson = json;
      },
    });
    const inFlight = new Set<string>();
    const deviceLayout: PingLayout = {
      ...EMPTY_LAYOUT,
      pinnedConversations: ["g:general"],
    };

    const offline = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides: {},
      conversationKeys: ["g:general"],
      store,
      inFlight,
      sendImport: async () => ({ ok: false, unreachable: true, error: "offline" }),
    });
    expect(offline).toBe("unreachable");
    expect(store.has(pingScope("env-1", ME))).toBe(false);

    const online = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides: {},
      conversationKeys: ["g:general"],
      store,
      inFlight,
      sendImport: async () => ({ ok: true }),
    });
    expect(online).toBe("imported");
    expect(store.has(pingScope("env-1", ME))).toBe(true);
  });
});

describe("buildNitroPingList", () => {
  it("matches legacy mobilePingList behavior when every Ping 0.5.0 flag is off", () => {
    const overview = makeOverview();
    const prefs = { pinnedConversations: [] as string[], notifyOverrides: {} };
    const rows = pingInbox(overview, null, NOW_MS, prefs, "", "You", "Attachment").flatMap(
      (group) => group.rows,
    );
    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-off", ME)));

    const list = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: ALL_FLAGS_OFF,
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

    expect(list.actions.some((action) => action.id === "mentions")).toBe(true);
    expect(list.actions.some((action) => action.id === "activity")).toBe(false);
    expect(list.actions.some((action) => action.id === "files")).toBe(false);
    expect(list.sidebarOptions).toEqual([]);
    expect(list.activeCustomView).toBeNull();
    expect(list.sections.every((section) => section.inactive === 0)).toBe(true);
  });

  it("replaces mentions with Activity, adds Files, hides inactive with count, and reorders with minimal changes", () => {
    const overview = makeOverview();
    const entries: PingStateEntries<"sidebar"> = {
      prefs: {
        id: "prefs",
        value: { hideInactiveDays: 30, unreadOnly: false, showMuted: true },
        updatedAt: 100,
      },
    };
    const { layout, settings } = readPingSidebar(entries);
    const updates: Array<unknown> = [];
    const synced = {
      entries,
      settings,
      update: (changes: unknown) => updates.push(changes),
    };
    const prefs = { pinnedConversations: [] as string[], notifyOverrides: {} };
    const rows = pingInbox(overview, null, NOW_MS, prefs, "", "You", "Attachment").flatMap(
      (group) => group.rows,
    );
    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-on", ME)));
    const flags: NitroPingFlags = {
      sidebar: true,
      activity: true,
      threads: true,
      files: true,
      shortcuts: true,
      emoji: true,
    };

    const list = buildNitroPingList({
      rows,
      overview,
      layout,
      synced,
      flags,
      isOrgAdmin: true,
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

    // Activity replaces mentions; Files and Custom emoji are offered.
    expect(list.actions.some((action) => action.id === "activity")).toBe(true);
    expect(list.actions.some((action) => action.id === "mentions")).toBe(false);
    expect(list.actions.some((action) => action.id === "files")).toBe(true);
    expect(list.actions.some((action) => action.id === "custom-emoji")).toBe(true);

    // `quiet` (45 days old, read) is hidden; `alerts` (45 days old, unread) stays visible.
    const channels = list.sections.find((section) => section.id === "channels");
    expect(channels).toBeDefined();
    expect(channels?.inactive).toBe(1);
    expect(channels?.rows.map((row) => row.key)).toEqual(["g:general", "g:alerts"]);

    // Moving `alerts` up writes minimal `order:` entries via `placeConversation`.
    const menu = list.rowMenu(channels!.rows[1]!, channels);
    const moveUp = menu.find((item) => item.id === "row-up");
    expect(moveUp).toBeDefined();
    moveUp?.select();
    expect(updates).toHaveLength(1);
    const changes = updates[0] as ReadonlyArray<{ id: string }>;
    expect(changes.every((change) => change.id.startsWith("order:"))).toBe(true);

    // Revealing inactive brings `quiet` back.
    const revealedList = buildNitroPingList({
      rows,
      overview,
      layout,
      synced,
      flags,
      isOrgAdmin: false,
      filter: "all",
      query: "",
      now: NOW_MS,
      revealed: new Set(["channels"]),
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
    const revealedChannels = revealedList.sections.find((section) => section.id === "channels");
    expect(revealedChannels?.revealed).toBe(true);
    expect(revealedChannels?.rows.map((row) => row.key)).toContain("g:quiet");
  });
});

describe("threadFollowForMessage", () => {
  it("respects explicit follow/unfollow and merges imported read:<id> positions", () => {
    const overview = makeOverview();
    const rootMsg: TeamRelayChatMessage = {
      id: "1".repeat(64),
      author: BOB,
      content: "Root",
      createdAt: NOW_SEC - 100,
      edited: false,
      attachments: [],
    };
    const replyMsg: TeamRelayChatMessage = {
      id: "2".repeat(64),
      author: ME,
      content: "My reply",
      createdAt: NOW_SEC - 50,
      edited: false,
      rootId: rootMsg.id,
      attachments: [],
    };
    const items = [
      { kind: "message" as const, id: rootMsg.id, message: rootMsg },
      { kind: "message" as const, id: replyMsg.id, message: replyMsg },
    ];
    const key = `general:${rootMsg.id}`;
    const entries: PingStateEntries<"threads"> = {
      [key]: { id: key, value: { follow: false, readAt: 1000 }, updatedAt: 200 },
      [`read:${key}`]: { id: `read:${key}`, value: { readAt: 5000 }, updatedAt: 201 },
    };

    const result = threadFollowForMessage({
      entries,
      groupId: "general",
      messageId: rootMsg.id,
      items,
      overview,
    });
    expect(result.following).toBe(false);
    expect(result.readAt).toBe(5000);
  });
});

describe("Ping iPad hardware keyboard commands", () => {
  it("dispatches registered Ping navigation and view commands", () => {
    const handler = vi.fn();
    const stop = registerHardwareKeyboardCommand(
      ["pingNext", "pingNextUnread", "pingMarkAllRead", "pingViewActivity"],
      handler,
    );
    try {
      expect(dispatchHardwareKeyboardCommand("pingNext")).toBe(true);
      expect(dispatchHardwareKeyboardCommand("pingNextUnread")).toBe(true);
      expect(dispatchHardwareKeyboardCommand("pingMarkAllRead")).toBe(true);
      expect(dispatchHardwareKeyboardCommand("pingViewActivity")).toBe(true);
      expect(handler).toHaveBeenCalledTimes(4);
    } finally {
      stop();
    }
  });
});
