import {
  createDraftQueue,
  toWireDraft,
  type DraftVersion,
} from "@t3tools/client-runtime/state/ping-drafts";
import {
  EMPTY_LAYOUT,
  pingActivity,
  pingScope,
  type PingDraft,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { pingInbox } from "@t3tools/client-runtime/state/team-relay-messaging";
import { EMPTY_MESSAGING_PREFS } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { M } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  classifyDraftSaveFailure,
  clearSubmittedDraft,
  collectNewDueAnnouncements,
  createComposerSubmitStore,
  createHeldDraftStore,
  createPreSnapshotDraftStore,
  draftInComposer,
  dueLaterReminders,
  phoneDraftImport,
  phoneLaterImport,
  reconcileLocalDraftsAfterImport,
  reconcilePendingPhoneDrafts,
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
  search: false,
  directory: false,
  notifications: false,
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

    const { input: imported } = phoneLaterImport(prefs, keys, entries, NOW_MS);
    expect(imported.import).toBe(true);
    expect(imported.doc).toBe("later");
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

    const { reminders } = phoneLaterImport(prefs, keys, entries, NOW_MS);
    expect(reminders.changes).toHaveLength(1);
    expect(reminders.changes[0]).toMatchObject({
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

    const { input: imported, conflicts } = phoneDraftImport(local.entries(), entries, NOW_MS);
    expect(imported.changes.map((c) => c.id)).toEqual(["g:general"]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      id: "g:general:root-1",
      value: { text: "My unsent phone reply" },
    });
  });

  it("preserves an unsent local draft as a conflict when its synced entry was removed (tombstone) (B1)", () => {
    const local = new Map<string, PingDraft>([
      ["g:general", { text: "Unsent phone text", attachments: [], picked: [] }],
    ]);
    const entries: PingStateEntries<"drafts"> = {
      "g:general": { id: "g:general", value: null, updatedAt: NOW_MS - 1_000 },
    };

    const { confirmedKeys: tombstoneConfirmed, conflicts } = reconcileLocalDraftsAfterImport(
      local.entries(),
      entries,
      NOW_MS,
    );
    expect(tombstoneConfirmed).toEqual([]);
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

  it("never resurrects a deleted desktop draft across sync off -> phone draft -> desktop delete -> sync on (C1)", async () => {
    const activityDrafts = new Map<string, PingDraft>();
    const preSnapshot = createPreSnapshotDraftStore();
    const firstDraft: PingDraft = { text: "offline phone text", attachments: [], picked: [] };
    const secondDraft: PingDraft = { text: "brand new typing", attachments: [], picked: [] };
    activityDrafts.set("g:general", firstDraft);
    activityDrafts.set("g:in-flight", firstDraft);

    // Desktop deleted g:general (tombstone) while sync was off; g:in-flight has no server entry yet.
    const entries: PingStateEntries<"drafts"> = {
      "g:general": { id: "g:general", value: null, updatedAt: NOW_MS - 1_000 },
    };

    // Leftover phone draft in activity.drafts must NOT appear as pre-snapshot typing.
    expect(preSnapshot.get("scope-1:g:general")).toBeUndefined();

    const savedUpdates: Array<ReadonlyArray<{ readonly id: string; readonly value: unknown }>> = [];
    const conflicts: Array<{ readonly id: string; readonly text: string }> = [];

    const result = await reconcilePendingPhoneDrafts({
      drafts: activityDrafts,
      entries,
      now: NOW_MS,
      saveImport: async (input) => {
        savedUpdates.push(input.changes);
        // Simulate the user overwriting g:in-flight locally while the import RPC is in flight.
        activityDrafts.set("g:in-flight", secondDraft);
        return {
          "g:in-flight": {
            id: "g:in-flight",
            value: input.changes[0]!.value,
            updatedAt: NOW_MS,
          },
        };
      },
      recordConflict: (id, wire) => conflicts.push({ id, text: wire.text }),
    });

    expect(result).toBe("reconciled");
    // Must NEVER send g:general over the desktop deletion tombstone!
    expect(savedUpdates).toHaveLength(1);
    expect(savedUpdates[0]?.map((c) => c.id)).toEqual(["g:in-flight"]);
    // g:general becomes a conflict choice ("Save mine / Use synced") and its old local entry is removed.
    expect(conflicts).toEqual([{ id: "g:general", text: "offline phone text" }]);
    expect(activityDrafts.has("g:general")).toBe(false);
    // g:in-flight was replaced locally while in flight, so the newer local object MUST NOT be deleted!
    expect(activityDrafts.get("g:in-flight")).toBe(secondDraft);
  });

  it("keeps the send/schedule lock across unmount+remount and never clears newer text (C2)", () => {
    const store = createComposerSubmitStore();
    const place = "env-1:me:g:general";
    const notifications: boolean[] = [];
    const unsubscribe = store.subscribe(() => notifications.push(store.isSubmitting(place)));

    try {
      // 1. Start slow schedule on initial mount.
      const first = store.beginSubmit(place);
      expect(first).not.toBeNull();
      expect(store.isSubmitting(place)).toBe(true);

      // 2. User switches to Files tab and back (new composer instance reads same store).
      expect(store.isSubmitting(place)).toBe(true);
      // Second schedule attempt on the remounted composer MUST be blocked!
      expect(store.beginSubmit(place)).toBeNull();

      // 3. User edits text on the remounted composer while the slow schedule is still in flight.
      store.noteEdit(place);

      // 4. Slow 1st schedule finishes: revision changed, so newer text MUST NOT be cleared!
      expect(store.isCurrentRevision(place, first!.revision)).toBe(false);
      const patch = clearSubmittedDraft(
        { text: "typed after remount", picked: [], attachments: [] },
        {
          text: "typed after remount",
          attachmentShas: new Set(),
          clearAttachments: true,
          revisionMatches: store.isCurrentRevision(place, first!.revision),
        },
      );
      expect(patch.text).toBeUndefined();

      store.endSubmit(place);
      expect(store.isSubmitting(place)).toBe(false);
      expect(notifications).toEqual([true, false]);
    } finally {
      unsubscribe();
    }
  });

  it("keeps a draft queued on a wrong-account refusal while preserving the captured me (B2)", async () => {
    expect(
      classifyDraftSaveFailure(new TeamRelayError({ reason: "conflict", detail: "stale" })),
    ).toBe("conflict");
    expect(
      classifyDraftSaveFailure(new TeamRelayError({ reason: "too-large", detail: "big" })),
    ).toBe("too-large");
    expect(
      classifyDraftSaveFailure(
        new TeamRelayError({ reason: "refused", detail: "different account signed in" }),
      ),
    ).toBe(false);

    vi.useFakeTimers();
    try {
      const queue = createDraftQueue();
      let signedIn = BOB;
      const seenMe: string[] = [];
      const meAtTyping = ME;
      const saveForTypingAccount = async (
        changes: ReadonlyArray<{ readonly id: string; readonly value: unknown }>,
      ) => {
        seenMe.push(meAtTyping);
        if (signedIn !== meAtTyping) {
          return classifyDraftSaveFailure(
            new TeamRelayError({ reason: "refused", detail: "wrong account" }),
          );
        }
        return changes.map((c) => ({ id: c.id, updatedAt: NOW_MS }));
      };

      queue.put(
        {
          id: "g:general",
          value: { text: "Alice draft", attachments: [], mentions: [], updatedAt: NOW_MS },
          expectedUpdatedAt: null,
        },
        saveForTypingAccount,
      );
      await vi.advanceTimersByTimeAsync(1_100);
      // Refused while BOB is signed in -> stays queued and keeps sending original ME!
      expect(seenMe.length).toBeGreaterThanOrEqual(1);
      expect(seenMe.every((id) => id === ME)).toBe(true);
      expect(queue.get("g:general")?.value?.text).toBe("Alice draft");

      // Once ME is back, retry delivers with the original captured `me`.
      const attemptsBefore = seenMe.length;
      signedIn = ME;
      queue.retryNow();
      await vi.advanceTimersByTimeAsync(1_100);
      expect(seenMe.length).toBeGreaterThan(attemptsBefore);
      expect(seenMe.every((id) => id === ME)).toBe(true);
      expect(queue.get("g:general")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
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
      later,
      scheduled,
      seenReminders,
      announcedScheduled,
    });
    expect(second).toEqual([]);

    const due = dueLaterReminders(later, NOW_MS + 5_000);
    expect(due.map((item) => item.id)).toEqual(["new-due", "old-due"]);
  });

  it("still announces an imported reminder in-app without OS-alarm suppression (B7)", () => {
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

    const notices = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      later,
      scheduled: null,
      seenReminders: new Map(),
      announcedScheduled: new Set(),
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "reminder", text: "Follow up" });
  });

  it("records reminders and failed scheduled sends that came due while Do Not Disturb is on as seen so they never replay afterwards (C5)", () => {
    const subscribedAt = NOW_MS;
    const seenReminders = new Map<string, number>();
    const announcedScheduled = new Set<string>();
    const later: PingStateEntries<"later"> = {
      "dnd-rem": {
        id: "dnd-rem",
        value: {
          conversationKey: "g:general",
          eventId: "dnd-rem",
          text: "Quiet reminder",
          createdAt: NOW_MS - 10_000,
          state: "in_progress",
          remindAt: NOW_MS + 1_000,
          notifiedBy: ME,
        },
        updatedAt: subscribedAt + 1_000,
      },
    };
    const scheduled: PingStateEntries<"scheduled"> = {
      "dnd-fail": {
        id: "dnd-fail",
        value: {
          groupId: "general",
          content: "Quiet failed post",
          attachments: [],
          sendAt: NOW_MS + 500,
          state: "failed",
          hostKey: ME,
          error: "Offline",
        },
        updatedAt: subscribedAt + 2_000,
      },
    };

    // While Do Not Disturb is on, nothing is announced, AND both items are recorded as seen.
    const whileDnd = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      doNotDisturb: true,
      later,
      scheduled,
      seenReminders,
      announcedScheduled,
    });
    expect(whileDnd).toEqual([]);

    // Once Do Not Disturb turns off, previously due items must NOT pop up.
    const afterDnd = collectNewDueAnnouncements({
      me: ME,
      subscribedAt,
      doNotDisturb: false,
      later,
      scheduled,
      seenReminders,
      announcedScheduled,
    });
    expect(afterDnd).toEqual([]);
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

describe("a phone draft that disagrees with the synced one", () => {
  const phoneDraft = (text: string, sha256?: string) =>
    toWireDraft(
      {
        text,
        picked: [],
        attachments: sha256 ? [{ sha256, name: "plan.pdf", mime: "application/pdf", size: 1 }] : [],
      },
      NOW_MS,
    );

  it("is joined by a second one, never replaced, until its own editor changes it", () => {
    const store = createHeldDraftStore({ read: () => null, write: async () => {} });
    const typing: DraftVersion = { stamp: null, conflict: true };
    store.hold("me:g:general", phoneDraft("typed while loading", "file-1"), typing);
    store.hold("me:g:general", phoneDraft("typed while loading!", "file-1"), typing);
    store.hold("me:g:general", phoneDraft("written with sync off", "file-2"));

    const both = "typed while loading!\n\nwritten with sync off";
    expect(store.get("me:g:general")?.text).toBe(both);
    expect(store.get("me:g:general")?.attachments.map(({ sha256 }) => sha256)).toEqual([
      "file-1",
      "file-2",
    ]);
    // Its own earlier save ending can't clear the text that joined it.
    store.hold("me:g:general", null, typing);
    expect(store.get("me:g:general")?.text).toBe(both);

    const continued: DraftVersion = { stamp: null, conflict: true };
    store.own(store.get("me:g:general")!, continued);
    store.hold("me:g:general", phoneDraft("one message"), continued);
    expect(store.get("me:g:general")?.text).toBe("one message");
    expect(store.get("someone-else:g:general")).toBeNull();
  });

  it("loses only the sent text when it joined a message that was being sent", () => {
    const store = createHeldDraftStore({ read: () => null, write: async () => {} });
    const sending: DraftVersion = { stamp: null, conflict: true };
    store.hold("me:g:general", phoneDraft("sent", "file-1"), sending);
    store.hold("me:g:general", phoneDraft("still a draft", "file-2"));
    store.dropSent("me:g:general", { text: "sent", attachmentShas: new Set(["file-1"]) });
    expect(store.get("me:g:general")).toMatchObject({
      text: "still a draft",
      attachments: [{ sha256: "file-2" }],
    });
  });

  it("is what a finished send cleans up, so attachments that weren't sent stay", () => {
    const held = phoneDraft("hello", "file-1");
    const continued = draftInComposer(held, undefined, null)!;
    expect(
      clearSubmittedDraft(
        { ...continued, picked: [] },
        { text: "hello", attachmentShas: new Set(), clearAttachments: false },
      ),
    ).toMatchObject({ text: "", attachments: held.attachments });
    expect(draftInComposer(null, { value: null }, held)).toBeNull();
    expect(draftInComposer(null, undefined, held)).toBe(held);
  });
});
