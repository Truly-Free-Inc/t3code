import {
  EMPTY_LAYOUT,
  pingActivity,
  pingScope,
  type PingDraft,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { pingInbox } from "@t3tools/client-runtime/state/team-relay-messaging";
import { EMPTY_MESSAGING_PREFS } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { M } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  clearSubmittedDraft,
  collectNewDueAnnouncements,
  dueLaterReminders,
  laterReminderUpgradeChanges,
  phoneDraftImport,
  phoneLaterImport,
  reconcileLocalDraftsAfterImport,
  skippedDraftConflicts,
} from "./pingLaterDrafts.logic.ts";
import { buildNitroPingList, type NitroPingFlags } from "./pingNitroInbox.ts";
import { accountConversationKeys } from "./pingSidebarStorage.logic.ts";

const ME = "a".repeat(64);
const BOB = "b".repeat(64);
const NOW_MS = 1_750_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);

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
};

function makeOverview(): TeamRelayChatOverview {
  return {
    me: ME,
    confidentialMode: true,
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
    ],
    confidentialPeers: [{ peer: BOB, lastActivityAt: NOW_SEC - 120 }],
  };
}

describe("Later one-time import and reminder upgrade", () => {
  it("imports only this account's saved messages and reminders, keeping confidential text/reminders out", () => {
    const overview = makeOverview();
    const keys = accountConversationKeys(overview);
    const prefs = {
      ...EMPTY_MESSAGING_PREFS,
      savedMessages: [
        {
          messageId: "m-general",
          conversationKey: "g:general",
          author: "Bob",
          excerpt: "Ship it",
          savedAt: NOW_MS - 10_000,
        },
        {
          messageId: "m-other-account",
          conversationKey: "g:other-account",
          author: "Alice",
          excerpt: "Wrong account",
          savedAt: NOW_MS - 9_000,
        },
        {
          messageId: "m-secret",
          conversationKey: `c:${BOB}`,
          author: "Bob",
          excerpt: "Top secret",
          savedAt: NOW_MS - 8_000,
        },
      ],
      reminders: [
        {
          messageId: "m-general",
          conversationKey: "g:general",
          author: "Bob",
          excerpt: "Ship it",
          remindAt: NOW_MS + 3_600_000,
        },
        {
          messageId: "m-secret",
          conversationKey: `c:${BOB}`,
          author: "Bob",
          excerpt: "Top secret",
          remindAt: NOW_MS + 3_600_000,
        },
      ],
    };
    const entries: PingStateEntries<"later"> = {
      "m-deleted": { id: "m-deleted", value: null, updatedAt: 100 },
    };

    const imported = phoneLaterImport(prefs, keys, entries, NOW_MS);
    expect(imported.import).toBe(true);
    expect(imported.doc).toBe("later");
    if (imported.doc !== "later") throw new Error("expected later update");
    const byId = new Map(imported.changes.map((c) => [c.id, c.value]));
    expect(byId.has("m-other-account")).toBe(false);
    expect(byId.get("m-general")).toMatchObject({
      conversationKey: "g:general",
      text: "Ship it",
      remindAt: NOW_MS + 3_600_000,
    });
    expect(byId.get("m-secret")?.text).toBeUndefined();
    expect(byId.get("m-secret")?.remindAt).toBeUndefined();
  });

  it("upgrades an existing Later entry without a reminder time using a normal update", () => {
    const overview = makeOverview();
    const keys = accountConversationKeys(overview);
    const entries: PingStateEntries<"later"> = {
      "m-existing": {
        id: "m-existing",
        value: {
          conversationKey: "g:general",
          eventId: "m-existing",
          text: "Already in Later",
          createdAt: NOW_MS - 50_000,
          state: "in_progress",
        },
        updatedAt: 500,
      },
      "m-tombstone": { id: "m-tombstone", value: null, updatedAt: 600 },
    };
    const prefs = {
      ...EMPTY_MESSAGING_PREFS,
      reminders: [
        {
          messageId: "m-existing",
          conversationKey: "g:general",
          author: "Bob",
          excerpt: "Already in Later",
          remindAt: NOW_MS + 3_600_000,
        },
        {
          messageId: "m-tombstone",
          conversationKey: "g:general",
          author: "Bob",
          excerpt: "Removed",
          remindAt: NOW_MS + 3_600_000,
        },
      ],
    };

    const upgrades = laterReminderUpgradeChanges(prefs, keys, entries, NOW_MS);
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]).toMatchObject({
      id: "m-existing",
      expectedUpdatedAt: 500,
      value: { remindAt: NOW_MS + 3_600_000 },
    });
  });
});

describe("Drafts one-time import and conflict preservation", () => {
  it("imports only g: drafts and surfaces skipped differing local drafts as conflicts", () => {
    const local = new Map<string, PingDraft>([
      ["g:general", { text: "Local draft", attachments: [], picked: [] }],
      ["g:general/root-1", { text: "My unsent phone reply", attachments: [], picked: [] }],
      [`c:${BOB}`, { text: "Private draft", attachments: [], picked: [] }],
    ]);
    const entries: PingStateEntries<"drafts"> = {
      "g:general:root-1": {
        id: "g:general:root-1",
        value: {
          text: "Desktop reply",
          attachments: [],
          mentions: [],
          updatedAt: NOW_MS - 5_000,
        },
        updatedAt: NOW_MS - 5_000,
      },
    };

    const imported = phoneDraftImport(local.entries(), entries, NOW_MS);
    expect(imported.changes.map((c) => c.id)).toEqual(["g:general"]);

    const conflicts = skippedDraftConflicts(local.entries(), entries, NOW_MS);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      key: "g:general/root-1",
      id: "g:general:root-1",
      wire: { text: "My unsent phone reply" },
    });
  });

  it("preserves an unsent local draft as a conflict when its synced entry was removed (tombstone) (B1)", () => {
    const local = new Map<string, PingDraft>([
      ["g:general", { text: "Unsent phone text", attachments: [], picked: [] }],
    ]);
    const entries: PingStateEntries<"drafts"> = {
      "g:general": { id: "g:general", value: null, updatedAt: NOW_MS - 1_000 },
    };

    const conflicts = skippedDraftConflicts(local.entries(), entries, NOW_MS);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      key: "g:general",
      id: "g:general",
      wire: { text: "Unsent phone text" },
    });

    // When an import returns Success but another computer's newer text won, keep as conflict (B1).
    const postImportEntries: PingStateEntries<"drafts"> = {
      "g:general": {
        id: "g:general",
        value: { text: "Newer desktop text", attachments: [], mentions: [], updatedAt: NOW_MS },
        updatedAt: NOW_MS,
      },
      "g:synced-ok": {
        id: "g:synced-ok",
        value: { text: "Exact match", attachments: [], mentions: [], updatedAt: NOW_MS },
        updatedAt: NOW_MS,
      },
    };
    const both = new Map<string, PingDraft>([
      ["g:general", { text: "Unsent phone text", attachments: [], picked: [] }],
      ["g:synced-ok", { text: "Exact match", attachments: [], picked: [] }],
    ]);
    const reconciled = reconcileLocalDraftsAfterImport(both.entries(), postImportEntries, NOW_MS);
    expect(reconciled.confirmedKeys).toEqual(["g:synced-ok"]);
    expect(reconciled.conflicts.map((c) => c.key)).toEqual(["g:general"]);
  });
});

describe("clearSubmittedDraft (B4, B9)", () => {
  it("preserves later typing and newly added attachments after scheduling or sending (B4)", () => {
    const fileA = { sha256: "a".repeat(64), name: "a.txt", mime: "text/plain", size: 10 };
    const fileB = { sha256: "b".repeat(64), name: "b.txt", mime: "text/plain", size: 20 };
    const current: PingDraft = {
      text: "Hello world + typed while saving",
      picked: [],
      attachments: [fileA, fileB],
      alsoToChannel: true,
    };
    const patch = clearSubmittedDraft(current, {
      text: "Hello world",
      attachmentShas: new Set([fileA.sha256]),
      clearAttachments: true,
    });
    expect(patch.text).toBeUndefined();
    expect(patch.attachments).toEqual([fileB]);
  });

  it("preserves hidden synced attachments when sending text with Files turned off (B9)", () => {
    const fileA = { sha256: "a".repeat(64), name: "a.txt", mime: "text/plain", size: 10 };
    const current: PingDraft = {
      text: "Hello world",
      picked: [],
      attachments: [fileA],
    };
    const patch = clearSubmittedDraft(current, {
      text: "Hello world",
      attachmentShas: new Set(),
      clearAttachments: false,
    });
    expect(patch.text).toBe("");
    expect(patch.attachments).toEqual([fileA]);
  });
});

describe("In-app reminder and failed scheduled send delivery", () => {
  it("announces due reminders and failed scheduled sends once and skips pre-subscribe/confidential entries", () => {
    const subscribedAt = NOW_MS;
    const seenReminders = new Map<string, number>();
    const announcedScheduled = new Set<string>();
    const later: PingStateEntries<"later"> = {
      "old-due": {
        id: "old-due",
        value: {
          text: "Fired before open",
          createdAt: NOW_MS - 10_000,
          state: "in_progress",
          remindAt: NOW_MS - 5_000,
          notifiedBy: ME,
        },
        updatedAt: subscribedAt - 100,
      },
      "new-due": {
        id: "new-due",
        value: {
          text: "Send notes",
          createdAt: NOW_MS - 10_000,
          state: "in_progress",
          remindAt: NOW_MS + 1_000,
          notifiedBy: ME,
        },
        updatedAt: subscribedAt + 1_000,
      },
      "secret-due": {
        id: "secret-due",
        value: {
          conversationKey: `c:${BOB}`,
          createdAt: NOW_MS - 10_000,
          state: "in_progress",
          remindAt: NOW_MS + 1_000,
          notifiedBy: ME,
        },
        updatedAt: subscribedAt + 1_000,
      },
    };
    const scheduled: PingStateEntries<"scheduled"> = {
      "sched-fail": {
        id: "sched-fail",
        value: {
          groupId: "general",
          content: "Hello tomorrow",
          attachments: [],
          sendAt: NOW_MS + 500,
          state: "failed",
          hostKey: ME,
          error: "Channel is archived.",
        },
        updatedAt: subscribedAt + 2_000,
      },
    };

    const first = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      device: EMPTY_MESSAGING_PREFS,
      later,
      scheduled,
      seenReminders,
      announcedScheduled,
    });
    expect(first).toHaveLength(2);
    expect(first.map((n) => n.kind)).toEqual(["reminder", "scheduled_failed"]);

    // Second pass with identical state produces zero duplicate announcements.
    const second = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      device: EMPTY_MESSAGING_PREFS,
      later,
      scheduled,
      seenReminders,
      announcedScheduled,
    });
    expect(second).toEqual([]);

    const due = dueLaterReminders(later, NOW_MS + 5_000);
    expect(due.map((item) => item.id)).toEqual(["new-due", "old-due"]);
  });

  it("still announces an imported reminder in-app even when the phone's old prefs held the same remindAt (B7)", () => {
    const subscribedAt = NOW_MS;
    const remindAt = NOW_MS + 1_000;
    const later: PingStateEntries<"later"> = {
      "imported-rem": {
        id: "imported-rem",
        value: {
          conversationKey: "g:general",
          eventId: "imported-rem",
          text: "Follow up",
          createdAt: NOW_MS - 10_000,
          state: "in_progress",
          remindAt,
          notifiedBy: ME,
        },
        updatedAt: subscribedAt + 1_000,
      },
    };
    const deviceWithOldReminder = {
      ...EMPTY_MESSAGING_PREFS,
      reminders: [
        {
          messageId: "imported-rem",
          conversationKey: "g:general",
          author: "Bob",
          excerpt: "Follow up",
          remindAt,
        },
      ],
    };

    const notices = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      device: deviceWithOldReminder,
      later,
      scheduled: null,
      seenReminders: new Map(),
      announcedScheduled: new Set(),
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "reminder", text: "Follow up" });
  });
});

describe("buildNitroPingList Round 2 flags", () => {
  it("normalizes later view back to all when every flag turns off and exposes Later/Drafts & sent/Link previews when on", () => {
    const overview = makeOverview();
    const prefs = { pinnedConversations: [] as string[], notifyOverrides: {} };
    const rows = pingInbox(overview, null, NOW_MS, prefs, "", "You", "Attachment").flatMap(
      (group) => group.rows,
    );
    const registry = AtomRegistry.make();
    const activity = registry.get(pingActivity(pingScope("env-r2", ME)));

    const offList = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: ALL_FLAGS_OFF,
      isOrgAdmin: false,
      filter: "later",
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

    const toggleLinkPreviews = vi.fn();
    const onList = buildNitroPingList({
      rows,
      overview,
      layout: EMPTY_LAYOUT,
      synced: null,
      flags: {
        ...ALL_FLAGS_OFF,
        later: true,
        drafts: true,
        scheduledSend: true,
        linkPreviews: true,
      },
      isOrgAdmin: false,
      filter: "later",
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
      linkPreviewsSetting: { enabled: true, disabled: false, toggle: toggleLinkPreviews },
    });

    expect(onList.activeCustomView).toBe("later");
    expect(onList.actions.some((a) => a.id === "later")).toBe(true);
    expect(onList.actions.some((a) => a.id === "saved")).toBe(false);
    expect(onList.actions.some((a) => a.id === "sent")).toBe(false);
    const lpOption = onList.sidebarOptions.find((o) => o.id === "opt:linkPreviews");
    expect(lpOption?.on).toBe(true);
    lpOption?.select();
    expect(toggleLinkPreviews).toHaveBeenCalledTimes(1);
  });
});
