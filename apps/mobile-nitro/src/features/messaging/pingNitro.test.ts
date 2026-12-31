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

import { resolveScrollPageAnchorKey } from "../../ui/ScrollPage.logic.ts";
import {
  dispatchHardwareKeyboardCommand,
  registerHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.logic.ts";
import { buildNitroPingList, type NitroPingFlags } from "./pingNitroInbox.ts";
import {
  applyNitroMuteChoice,
  applyNitroNotifyChoice,
  applySyncedMutedOverrides,
  buildThreadFollowIndex,
  canCreateChannelWebhook,
  createImportedScopesStore,
  nitroSyncedInboxRows,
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

    const overview = makeOverview();
    const first = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides,
      overview,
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
      overview,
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
      overview,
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

  it("imports all account mutes from the complete overview even when a search would filter rows (#1)", async () => {
    let savedJson: string | null = null;
    const store = createImportedScopesStore({
      read: () => savedJson,
      write: async (json) => {
        savedJson = json;
      },
    });
    const inFlight = new Set<string>();
    const overview = makeOverview();
    const notifyOverrides: Record<string, MessagingConversationNotify> = {
      "g:quiet": "nothing",
      "g:alerts": "nothing",
      "g:other-account": "nothing",
    };
    const sent: Array<ReadonlyArray<{ id: string; value: unknown }>> = [];

    const outcome = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout: EMPTY_LAYOUT,
      notifyOverrides,
      overview,
      store,
      inFlight,
      sendImport: async (changes) => {
        sent.push(changes as ReadonlyArray<{ id: string; value: unknown }>);
        return { ok: true };
      },
    });

    expect(outcome).toBe("imported");
    const ids = sent[0]!.map((c) => c.id);
    expect(ids).toContain("mute:g:quiet");
    expect(ids).toContain("mute:g:alerts");
    expect(ids).not.toContain("mute:g:other-account");
  });

  it("imports only stars belonging to this account and never invents Starred order entries (#2, k#2)", async () => {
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
      // Phone-wide pinnedConversations contains a star from another account (`g:other-account`).
      pinnedConversations: ["g:general", "g:other-account"],
    };
    const sent: Array<ReadonlyArray<{ id: string; value: unknown }>> = [];

    const outcome = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides: {},
      overview: makeOverview(),
      store,
      inFlight,
      sendImport: async (changes) => {
        sent.push(changes as ReadonlyArray<{ id: string; value: unknown }>);
        return { ok: true };
      },
    });

    expect(outcome).toBe("imported");
    expect(sent).toHaveLength(1);
    const ids = sent[0]!.map((c) => c.id);
    expect(ids).toContain("star:g:general");
    expect(ids).not.toContain("star:g:other-account");
    expect(ids.some((id) => id.startsWith("order:"))).toBe(false);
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
    const overview = makeOverview();

    const offline = await runOneTimeSidebarImport({
      scope: pingScope("env-1", ME),
      entries: {},
      deviceLayout,
      notifyOverrides: {},
      overview,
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
      overview,
      store,
      inFlight,
      sendImport: async () => ({ ok: true }),
    });
    expect(online).toBe("imported");
    expect(store.has(pingScope("env-1", ME))).toBe(true);
  });
});

describe("applyNitroMuteChoice and applyNitroNotifyChoice (#3)", () => {
  it("muting with sync on updates only the synced doc and never flips the phone's own mute", () => {
    const syncMute = vi.fn();
    const flipLocal = vi.fn();
    const onLoading = vi.fn();

    expect(
      applyNitroMuteChoice({
        sidebarOn: true,
        synced: true,
        key: "g:general",
        nextMuted: true,
        syncMute,
        flipLocal,
        onLoading,
      }),
    ).toBe("synced");
    expect(syncMute).toHaveBeenCalledWith("g:general", true);
    expect(flipLocal).not.toHaveBeenCalled();
    expect(onLoading).not.toHaveBeenCalled();
  });

  it("refuses local-only mute while the synced sidebar document is still loading", () => {
    const syncMute = vi.fn();
    const flipLocal = vi.fn();
    const onLoading = vi.fn();

    expect(
      applyNitroMuteChoice({
        sidebarOn: true,
        synced: false,
        key: "g:general",
        nextMuted: true,
        syncMute,
        flipLocal,
        onLoading,
      }),
    ).toBe("loading");
    expect(syncMute).not.toHaveBeenCalled();
    expect(flipLocal).not.toHaveBeenCalled();
    expect(onLoading).toHaveBeenCalledTimes(1);
  });

  it("notification selector with sync on does not mutate phone mute override", () => {
    const syncMute = vi.fn();
    const updateLocalLevel = vi.fn();
    const onLoading = vi.fn();

    // Choosing "nothing" mutes in synced doc only.
    applyNitroNotifyChoice({
      sidebarOn: true,
      synced: true,
      key: "g:general",
      level: "nothing",
      deviceOverride: "all",
      syncMute,
      updateLocalLevel,
      onLoading,
    });
    expect(syncMute).toHaveBeenCalledWith("g:general", true);
    expect(updateLocalLevel).not.toHaveBeenCalled();

    // Unmuting when the phone itself had a local mute override leaves the phone override untouched.
    applyNitroNotifyChoice({
      sidebarOn: true,
      synced: true,
      key: "g:general",
      level: "all",
      deviceOverride: "nothing",
      syncMute,
      updateLocalLevel,
      onLoading,
    });
    expect(syncMute).toHaveBeenCalledWith("g:general", false);
    expect(updateLocalLevel).not.toHaveBeenCalled();

    // Choosing "all" or "mentions" with sync on must never mutate the phone's own local level (A2).
    applyNitroNotifyChoice({
      sidebarOn: true,
      synced: true,
      key: "g:general",
      level: "all",
      deviceOverride: "mentions",
      syncMute,
      updateLocalLevel,
      onLoading,
    });
    expect(syncMute).toHaveBeenCalledWith("g:general", false);
    expect(updateLocalLevel).not.toHaveBeenCalled();

    // While loading, makes no local-only change.
    expect(
      applyNitroNotifyChoice({
        sidebarOn: true,
        synced: false,
        key: "g:general",
        level: "nothing",
        deviceOverride: undefined,
        syncMute,
        updateLocalLevel,
        onLoading,
      }),
    ).toBe("loading");
    expect(onLoading).toHaveBeenCalledTimes(1);
  });
});

describe("nitroSyncedInboxRows (#7, k#3, k#4)", () => {
  it("uses web channel order, keeps confidential fresh from live pings, and omits unjoined channels", () => {
    const overview: TeamRelayChatOverview = {
      me: ME,
      confidentialMode: true,
      activityKnown: true,
      people: [
        { pubkey: ME, displayName: "Me" },
        { pubkey: BOB, displayName: "Bob" },
      ],
      channels: [
        {
          groupId: "zeta",
          name: "zeta",
          kind: "public",
          member: true,
          members: [ME, BOB],
          lastActivityAt: NOW_SEC - 10,
          unreadCount: 0,
          mentionCount: 0,
        },
        {
          groupId: "alpha",
          name: "alpha",
          kind: "public",
          member: true,
          members: [ME, BOB],
          lastActivityAt: NOW_SEC - 1000,
          unreadCount: 0,
          mentionCount: 0,
        },
        {
          groupId: "unjoined",
          name: "unjoined",
          kind: "public",
          member: false,
          members: [BOB],
          lastActivityAt: NOW_SEC - 45 * DAY_SEC,
          unreadCount: 0,
          mentionCount: 0,
        },
      ],
      confidentialPeers: [{ peer: BOB, lastActivityAt: NOW_SEC - 500 }],
    };
    const live = {
      pings: { [`c:${BOB}`]: NOW_SEC - 5 },
      typing: {},
      presence: {},
      messages: {},
    };
    const prefs = { pinnedConversations: ["g:zeta"], notifyOverrides: {} };
    const phoneRows = pingInbox(
      overview,
      live as never,
      NOW_MS,
      prefs,
      "",
      "You",
      "Attachment",
    ).flatMap((group) => group.rows);

    const syncedRows = nitroSyncedInboxRows(
      overview,
      phoneRows,
      prefs.notifyOverrides,
      live.pings,
      new Map(),
    );

    // Unjoined channel omitted; channels ordered alphabetically (alpha before zeta), not by pin/recency.
    expect(syncedRows.map((row) => row.key)).toEqual(["g:alpha", "g:zeta", `c:${BOB}`]);
    // Live confidential ping preserves `fresh` and dot badge even after pingInbox folded pings.
    const confidentialRow = syncedRows.find((row) => row.key === `c:${BOB}`);
    expect(confidentialRow?.fresh).toBe(true);
    expect(confidentialRow?.badge).toBe("•");
  });

  it("keeps archived joined conversations in the synced inbox alongside shared active rows (A3)", () => {
    const overview: TeamRelayChatOverview = {
      ...makeOverview(),
      channels: [
        ...makeOverview().channels,
        {
          groupId: "old-proj",
          name: "old-proj",
          kind: "public",
          member: true,
          archived: true,
          members: [ME, BOB],
          lastActivityAt: NOW_SEC - 10 * DAY_SEC,
          unreadCount: 0,
          mentionCount: 0,
        },
      ],
    };
    const prefs = { pinnedConversations: [] as string[], notifyOverrides: {} };
    const phoneRows = pingInbox(overview, null, NOW_MS, prefs, "", "You", "Attachment").flatMap(
      (group) => group.rows,
    );
    const syncedRows = nitroSyncedInboxRows(
      overview,
      phoneRows,
      prefs.notifyOverrides,
      undefined,
      new Map(),
    );
    expect(syncedRows.some((row) => row.key === "g:old-proj" && row.archived)).toBe(true);
  });
});

describe("canCreateChannelWebhook (#14)", () => {
  it("matches server PingWebhooks create rules", () => {
    const base = makeOverview().channels[0]!;
    expect(canCreateChannelWebhook(base)).toBe(true);
    expect(canCreateChannelWebhook({ ...base, member: false })).toBe(false);
    expect(canCreateChannelWebhook({ ...base, archived: true })).toBe(false);
    expect(canCreateChannelWebhook({ ...base, webhookRestriction: "archived" })).toBe(false);
    expect(canCreateChannelWebhook({ ...base, webhookRestriction: "admins" })).toBe(false);
    expect(canCreateChannelWebhook({ ...base, posting: "admins", admin: false })).toBe(false);
    expect(canCreateChannelWebhook({ ...base, posting: "admins", admin: true })).toBe(true);
    expect(canCreateChannelWebhook({ ...base, kind: "dm" })).toBe(false);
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

  it("normalizes an open Ping 0.5.0 view back to all when every flag turns off (#5)", () => {
    const overview = makeOverview();
    const prefs = { pinnedConversations: [] as string[], notifyOverrides: {} };
    const rows = pingInbox(overview, null, NOW_MS, prefs, "", "You", "Attachment").flatMap(
      (group) => group.rows,
    );
    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-off-5", ME)));

    const list = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: ALL_FLAGS_OFF,
      isOrgAdmin: false,
      filter: "activity",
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

    expect(list.filter).toBe("all");
    expect(list.sections.flatMap((section) => section.rows).length).toBeGreaterThan(0);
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
      later: false,
      drafts: false,
      scheduledSend: false,
      files: true,
      linkPreviews: false,
      shortcuts: true,
      emoji: true,
      huddles: false,
      search: false,
      directory: false,
      notifications: false,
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

  it("follows the root thread, not the reply id, for a reply also posted to the channel (#8)", () => {
    const overview = makeOverview();
    const rootMsg: TeamRelayChatMessage = {
      id: "1".repeat(64),
      author: BOB,
      content: "Root",
      createdAt: NOW_SEC - 100,
      edited: false,
      attachments: [],
    };
    const broadcastReply: TeamRelayChatMessage = {
      id: "2".repeat(64),
      author: BOB,
      content: "Broadcast reply",
      createdAt: NOW_SEC - 20,
      edited: false,
      rootId: rootMsg.id,
      alsoToChannel: true,
      attachments: [],
    };
    const items = [
      { kind: "message" as const, id: rootMsg.id, message: rootMsg },
      { kind: "message" as const, id: broadcastReply.id, message: broadcastReply },
    ];
    const rootKey = `general:${rootMsg.id}`;
    const entries: PingStateEntries<"threads"> = {
      [rootKey]: { id: rootKey, value: { follow: true, readAt: 4000 }, updatedAt: 200 },
    };

    const result = threadFollowForMessage({
      entries,
      groupId: "general",
      messageId: broadcastReply.id,
      items,
      overview,
    });
    expect(result.id).toBe(rootKey);
    expect(result.following).toBe(true);
    expect(result.readAt).toBe(4000);

    const index = buildThreadFollowIndex({ entries, groupId: "general", items, overview });
    expect(index.size).toBe(1);
    expect(index.get(broadcastReply.rootId ?? broadcastReply.id)).toEqual(result);
  });
});

describe("ScrollPage anchor key resolution (A1)", () => {
  it("resolves direct, nested-array, and fragment keys without changing top-level callers", () => {
    expect(resolveScrollPageAnchorKey([".$label", ".$other"], "label")).toBe(".$label");
    expect(resolveScrollPageAnchorKey([".$older", ".2:$msg-abc", ".$ephemeral"], "msg-abc")).toBe(
      ".2:$msg-abc",
    );
    expect(resolveScrollPageAnchorKey(["frag/.$msg-xyz"], "msg-xyz")).toBe("frag/.$msg-xyz");
    expect(resolveScrollPageAnchorKey([".$other"], "missing")).toBe(".$missing");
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
