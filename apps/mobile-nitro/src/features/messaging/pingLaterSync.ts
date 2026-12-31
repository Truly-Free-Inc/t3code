import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import {
  draftDestination,
  restoreDraft,
  toWireDraft,
  wireDraftId,
  type DraftVersion,
  type SaveDrafts,
} from "@t3tools/client-runtime/state/ping-drafts";
import {
  savedItem,
  savedMessages,
  setReminder,
  tomorrowMorning,
} from "@t3tools/client-runtime/state/ping-later";
import {
  pingGroupMentionFields,
  pingGroupMentionsIn,
  type PingGroupTarget,
} from "@t3tools/client-runtime/state/ping-mentions";
import type { PingActivity, PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  isEnvironmentRpcUnavailable,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isTeamRelayError, teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type {
  MessagingConversationPrefs,
  SavedMessagingItem,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingDraft as StoredDraft,
  PingStateEntries,
  PingStateEntry,
  PingStateUpdate,
  PingSyncStatus,
} from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useMessages, type MessageResolver } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { chooseOption, pickDate, showToast } from "../../ui/uikit.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import {
  classifyDraftSaveFailure,
  clearSubmittedDraft,
  collectNewDueAnnouncements,
  composerSubmitStore,
  createHeldDraftStore,
  draftInComposer,
  phoneDraftValue,
  phoneLaterImport,
  preSnapshotDraftStore,
  reconcilePendingPhoneDrafts,
} from "./pingLaterDrafts.logic.ts";
import { accountConversationKeys, createImportedScopesStore } from "./pingSidebarStorage.logic.ts";
import { requestPingView, showBriefToast, usePingServerConfig } from "./pingSidebarStorage.ts";

const NO_LATER = Atom.make((): PingStateEntries<"later"> | null => null);
const NO_DRAFTS = Atom.make((): PingStateEntries<"drafts"> | null => null);
const NO_SCHEDULED = Atom.make((): PingStateEntries<"scheduled"> | null => null);
const NO_SYNC = Atom.make((): PingSyncStatus | null => null);
const DISABLED_ATOM = Atom.make(false);
const IDLE_SUBSCRIBE = () => () => {};

const PING_LATER_IMPORTED_FILE = "ping-later-imported.json";
const PING_DRAFT_CONFLICTS_FILE = "ping-draft-conflicts.json";

const laterImportedStore = createImportedScopesStore({
  read: () => {
    try {
      return t3Platform().readCacheFileSync(PING_LATER_IMPORTED_FILE) ?? null;
    } catch {
      return null;
    }
  },
  write: (json) => t3Platform().writeCacheFile(PING_LATER_IMPORTED_FILE, json),
});

export const heldDrafts = createHeldDraftStore({
  read: () => {
    try {
      return t3Platform().readCacheFileSync(PING_DRAFT_CONFLICTS_FILE) ?? null;
    } catch {
      return null;
    }
  },
  write: (json) => t3Platform().writeCacheFile(PING_DRAFT_CONFLICTS_FILE, json),
});

/** Opens a native preset + date/time sheet for reminders or scheduled send. */
export async function pickPingDateTime(input: {
  readonly title: string;
  readonly confirmTitle: string;
  readonly m: MessageResolver;
}): Promise<number | null> {
  const { title, confirmTitle, m } = input;
  const index = await chooseOption(title, [
    { title: m(msg("In 30 minutes")), selected: false },
    { title: m(msg("In one hour")), selected: false },
    { title: m(msg("Tomorrow at 9 AM")), selected: false },
    { title: m(msg("Custom date and time…")), selected: false },
  ]);
  if (index === 0) return Date.now() + 30 * 60_000;
  if (index === 1) return Date.now() + 60 * 60_000;
  if (index === 2) return tomorrowMorning(Date.now());
  if (index === 3) {
    const iso = await pickDate({
      title,
      confirmText: confirmTitle,
      initial: new Date(Date.now() + 60 * 60_000),
      minimum: new Date(Date.now() + 60_000),
    });
    if (!iso) return null;
    const at = Date.parse(iso);
    if (at > Date.now()) return at;
    showBriefToast(m(msg("Choose a future time.")));
  }
  return null;
}

/** Shared flags and write runners for Later, synced Drafts, and Scheduled send. */
export function useNitroPingLaterActions(environmentId: EnvironmentId, me?: string) {
  const m = useMessages();
  const config = usePingServerConfig(environmentId);
  const laterFlag = isPingFeatureOn(config, "later");
  const draftsFlag = isPingFeatureOn(config, "drafts");
  const scheduledFlag = isPingFeatureOn(config, "scheduledSend");
  const allowed = useAtomValue(
    laterFlag || draftsFlag || scheduledFlag
      ? teamRelayEnvironment.updatePingState.permissionAtom(environmentId)
      : DISABLED_ATOM,
  );
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  const saveWithResult = useCallback(
    async (
      input: PingStateUpdate,
      options?: { readonly silentIfUnreachable?: boolean },
    ): Promise<PingStateEntries<PingStateUpdate["doc"]> | null> => {
      const result = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.updatePingState,
        { environmentId, input },
        { reportFailure: false },
      );
      if (result._tag === "Success") {
        const record: Record<string, (typeof result.value.entries)[number]> = {};
        for (const entry of result.value.entries) {
          record[entry.id] = entry;
        }
        return record as PingStateEntries<PingStateUpdate["doc"]>;
      }
      const error = squashAtomCommandFailure(result);
      if (
        options?.silentIfUnreachable &&
        (isEnvironmentRpcUnavailable(error) ||
          (isTeamRelayError(error) && error.reason === "unreachable"))
      ) {
        return null;
      }
      showBriefToast(teamRelayFailure(error) ?? m(msg("Could not save changes.")));
      return null;
    },
    [environmentId, m],
  );

  const save = useCallback(
    async (
      input: PingStateUpdate,
      options?: { readonly silentIfUnreachable?: boolean },
    ): Promise<boolean> => (await saveWithResult(input, options)) !== null,
    [saveWithResult],
  );

  const saveDrafts: SaveDrafts = useCallback(
    async (changes) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.updatePingState,
        { environmentId, input: { doc: "drafts", changes, ...(me ? { me } : {}) } },
        { reportFailure: false },
      );
      if (result._tag === "Success") return result.value.entries;
      return classifyDraftSaveFailure(squashAtomCommandFailure(result));
    },
    [environmentId, me],
  );

  const warnDraft = useCallback(
    (reason: "conflict" | "too-large") => {
      showBriefToast(
        reason === "too-large"
          ? m(
              msg(
                "This draft is too large to sync. It stays in this session until you shorten it.",
              ),
            )
          : m(msg("This draft changed on another computer. Your text is still in the composer.")),
      );
    },
    [m],
  );

  return {
    save,
    saveWithResult,
    saveDrafts,
    warnDraft,
    allowed,
    later: allowed && laterFlag,
    drafts: writable && draftsFlag,
    scheduled: allowed && scheduledFlag,
  };
}

/** Synced saved messages + Remind me action when `pingFeatures.later` is on. */
export function useNitroLaterMessages(environmentId: EnvironmentId) {
  const m = useMessages();
  const { later, save } = useNitroPingLaterActions(environmentId);
  const entries = useAtomValue(
    later ? teamRelayEnvironment.pingDocument(environmentId, "later") : NO_LATER,
  );

  const mutate = (entry: SavedMessagingItem, at?: number): Promise<boolean> => {
    const id = entry.messageId;
    const existing = entries?.[id];
    const value = existing?.value ?? savedItem(entry);
    return save({
      doc: "later",
      changes: [
        {
          id,
          value: at !== undefined ? setReminder(value, at) : existing?.value ? null : value,
          expectedUpdatedAt: existing?.value ? existing.updatedAt : null,
        },
      ],
    });
  };

  const remind = async (entry: SavedMessagingItem) => {
    if (!later || entry.conversationKey.startsWith("c:")) return;
    const at = await pickPingDateTime({
      title: m(msg("Remind me")),
      confirmTitle: m(msg("Set reminder")),
      m,
    });
    if (at === null) return;
    if (await mutate(entry, at)) showBriefToast(m(msg("Reminder set")));
  };

  return {
    later,
    entries,
    syncedSaved: entries ? savedMessages(entries) : [],
    toggleSaved: (entry: SavedMessagingItem) => {
      const existed = Boolean(entries?.[entry.messageId]?.value);
      void mutate(entry).then((ok) => {
        if (ok) showBriefToast(existed ? m(msg("Removed from Later")) : m(msg("Saved to Later")));
      });
    },
    remind: later ? (entry: SavedMessagingItem) => void remind(entry) : undefined,
  };
}

const laterImporting = new Set<string>();
const draftsImporting = new Set<string>();

/**
 * One-time import of this phone's saved messages, reminders, and local `g:` drafts into the
 * synced `later` and `drafts` documents, scoped strictly to this account's complete `overview`.
 */
export function useNitroPingLaterSync(props: {
  readonly environmentId: EnvironmentId;
  readonly scope: string;
  readonly overview: TeamRelayChatOverview;
  readonly activity: PingActivity;
  readonly prefs: MessagingConversationPrefs;
}): void {
  const { environmentId, scope, overview, activity, prefs } = props;
  const { save, saveWithResult, later, drafts } = useNitroPingLaterActions(environmentId);
  const laterDone = useSyncExternalStore(
    laterImportedStore.subscribe,
    () => laterImportedStore.has(scope),
    () => laterImportedStore.has(scope),
  );
  const laterEntries = useAtomValue(
    later && !laterDone ? teamRelayEnvironment.pingDocument(environmentId, "later") : NO_LATER,
  );
  const draftEntries = useAtomValue(
    drafts ? teamRelayEnvironment.pingDocument(environmentId, "drafts") : NO_DRAFTS,
  );
  const sync = useAtomValue(
    later || drafts ? teamRelayEnvironment.pingSyncStatus(environmentId) : NO_SYNC,
  );

  // Wake a backed-off draft save as soon as the server comes back online.
  useEffect(() => {
    if (drafts && sync && sync !== "offline") activity.drafts.queue.retryNow();
  }, [activity, drafts, sync]);

  const runLaterImport = useEffectEvent(async (entries: PingStateEntries<"later">) => {
    if (laterImporting.has(scope) || laterImportedStore.has(scope)) return;
    const now = Date.now();
    const accountKeys = accountConversationKeys(overview);
    const { input: importUpdate, reminders } = phoneLaterImport(prefs, accountKeys, entries, now);
    if (importUpdate.changes.length === 0 && reminders.changes.length === 0) {
      await laterImportedStore.mark(scope);
      return;
    }
    laterImporting.add(scope);
    try {
      let ok = true;
      if (importUpdate.changes.length > 0) {
        ok = await save({ ...importUpdate, me: overview.me }, { silentIfUnreachable: true });
      }
      if (ok && reminders.changes.length > 0) {
        ok = await save({ ...reminders, me: overview.me }, { silentIfUnreachable: true });
      }
      if (ok) await laterImportedStore.mark(scope);
    } finally {
      laterImporting.delete(scope);
    }
  });

  // Reconcile pending phone-local drafts on every return to sync via shared `pendingPhoneDrafts`
  // so drafts written while sync was off never silently overwrite a desktop deletion (C1).
  const runDraftsImport = useEffectEvent(async (entries: PingStateEntries<"drafts">) => {
    if (draftsImporting.has(scope)) return;
    draftsImporting.add(scope);
    try {
      await reconcilePendingPhoneDrafts({
        drafts: activity.drafts,
        entries,
        now: Date.now(),
        saveImport: async (importUpdate) =>
          (await saveWithResult(
            { ...importUpdate, me: overview.me },
            { silentIfUnreachable: true },
          )) as PingStateEntries<"drafts"> | null,
        recordConflict: (id, wire) => heldDrafts.hold(`${activity.drafts.scope}:${id}`, wire),
      });
    } finally {
      draftsImporting.delete(scope);
    }
  });

  const ready = sync === "syncing" || sync === "unsupported";
  useEffect(() => {
    if (ready && laterEntries && !laterDone) void runLaterImport(laterEntries);
  }, [ready, laterEntries, laterDone]);

  useEffect(() => {
    if (ready && draftEntries) void runDraftsImport(draftEntries);
  }, [ready, draftEntries]);
}

/** Conversations with a draft (local or synced). One string per hook so typing doesn't re-render the list (C9). */
export function useNitroDraftConversations(
  environmentId: EnvironmentId,
  activity: PingActivity,
): ReadonlySet<string> {
  const { drafts: synced } = useNitroPingLaterActions(environmentId);
  const { queue } = activity.drafts;
  const saved = useAtomValue(
    synced ? teamRelayEnvironment.pingDocument(environmentId, "drafts") : NO_DRAFTS,
    (entries) =>
      Object.values(entries ?? {})
        .flatMap(({ id, value }) => (value ? [id] : []))
        .sort()
        .join("\n"),
  );
  const current = useSyncExternalStore(queue.subscribe, () => {
    const ids = new Set(synced && saved ? saved.split("\n") : []);
    for (const { id, value } of synced ? queue.changes() : []) {
      if (value) ids.add(id);
      else ids.delete(id);
    }
    return Array.from(ids).sort().join("\n");
  });
  const { drafts: local } = useSyncExternalStore(activity.subscribe, activity.read);
  return new Set([
    ...local.flatMap(({ key }) => (synced && !key.startsWith("c:") ? [] : [key])),
    ...(current ? current.split("\n").map((id) => draftDestination(id).key) : []),
  ]);
}

const seenReminderAlerts = new Map<string, number>();
const announcedScheduledKeys = new Set<string>();

/**
 * In-app delivery for newly due reminders (`notifiedBy === me`) and newly failed scheduled posts,
 * without announcing any entry twice. Skips entries that fired before this screen subscribed.
 */
export function useNitroReminderDelivery(
  environmentId: EnvironmentId,
  me: string | null,
  doNotDisturb = false,
): void {
  const m = useMessages();
  const { later, scheduled } = useNitroPingLaterActions(environmentId);
  const laterEntries = useAtomValue(
    later ? teamRelayEnvironment.pingDocument(environmentId, "later") : NO_LATER,
  );
  const scheduledEntries = useAtomValue(
    scheduled ? teamRelayEnvironment.pingDocument(environmentId, "scheduled") : NO_SCHEDULED,
  );
  const subscribedAt = useRef<number | null>(null);

  const announce = useEffectEvent((label: string, targetView: "later" | "scheduled") => {
    const dismiss = showToast({
      message: label,
      actionTitle: m(msg("Open")),
      onAction: () => requestPingView(targetView),
      onDismiss: () => undefined,
    });
    setTimeout(dismiss, 4500);
  });

  useEffect(() => {
    if (!me || (!later && !scheduled)) return;
    if (subscribedAt.current === null) subscribedAt.current = Date.now();
    // Always record what came due while Do Not Disturb is on so nothing pops up afterwards (C5).
    const notices = collectNewDueAnnouncements({
      me,
      subscribedAt: subscribedAt.current,
      doNotDisturb,
      later: laterEntries,
      scheduled: scheduledEntries,
      seenReminders: seenReminderAlerts,
      announcedScheduled: announcedScheduledKeys,
    });
    for (const notice of notices) {
      if (notice.kind === "reminder") {
        announce(
          notice.text ? m(msg`Reminder: ${{ text: notice.text }}`) : m(msg("Ping reminder due")),
          "later",
        );
      } else {
        announce(
          notice.text
            ? m(msg`Scheduled message failed: ${{ reason: notice.text }}`)
            : m(msg("Scheduled message failed")),
          "scheduled",
        );
      }
    }
  }, [doNotDisturb, later, laterEntries, m, me, scheduled, scheduledEntries]);
}

/**
 * Synced composer draft hook backed by the shared `activity.drafts.queue`.
 * Confidential conversations (`c:...`) always stay strictly local on the phone.
 */
export function useNitroComposerDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly activity: PingActivity;
  readonly key: string;
  readonly groups: ReadonlyArray<PingGroupTarget>;
}) {
  const { environmentId, overview, activity, key, groups } = input;
  const actions = useNitroPingLaterActions(environmentId, overview.me);
  const sync = actions.drafts && key.startsWith("g:");
  const id = wireDraftId(key);
  const place = `${activity.drafts.scope}:${key}`;
  const remote: PingStateEntry<"drafts"> | null | undefined = useAtomValue(
    sync ? teamRelayEnvironment.pingDocument(environmentId, "drafts") : NO_DRAFTS,
    (entries) => (entries === null ? undefined : (entries[id] ?? null)),
  );
  const queue = sync ? activity.drafts.queue : null;
  const conflictKey = sync ? `${activity.drafts.scope}:${id}` : null;
  const conflict = useSyncExternalStore(heldDrafts.subscribe, () =>
    conflictKey ? heldDrafts.get(conflictKey) : null,
  );
  const queued = useSyncExternalStore(queue?.subscribe ?? IDLE_SUBSCRIBE, () => queue?.get(id));

  const blank: PingDraft = { text: "", attachments: [], picked: [] };
  const [editing, setEditing] = useState<{
    readonly sync: boolean;
    readonly value: PingDraft;
    readonly version: DraftVersion;
  } | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const remoteValue = phoneDraftValue(remote);
  // Keep pre-snapshot typing separate from leftover phone drafts in `activity.drafts` (B5, C1).
  const pendingLocal = sync && remote === undefined ? preSnapshotDraftStore.get(place) : undefined;
  const wire = draftInComposer(conflict, queued, remoteValue);
  const current: PingDraft =
    editing?.sync === sync
      ? editing.value
      : sync
        ? (pendingLocal ?? (wire ? restoreDraft(wire, overview) : blank))
        : (activity.drafts.get(key) ?? blank);

  const typed = useRef<typeof editing>(null);
  const waiting = useRef(pendingLocal !== undefined);

  const held = () => (conflictKey ? heldDrafts.get(conflictKey) : null);
  const beforeSnapshot = () =>
    sync && remote === undefined ? preSnapshotDraftStore.get(place) : undefined;

  // Reads the stores, not this render: a send can end after the composer has gone (C2).
  const latest = (): PingDraft => {
    if (typed.current?.sync === sync) return typed.current.value;
    if (!sync) return activity.drafts.get(key) ?? blank;
    const early = beforeSnapshot();
    if (early) return early;
    const saved = draftInComposer(held(), queue?.get(id), remoteValue);
    return saved ? restoreDraft(saved, overview) : blank;
  };

  const editorVersion = (): DraftVersion => {
    if (typed.current?.sync === sync) return typed.current.version;
    if (beforeSnapshot()) return { stamp: null, conflict: false };
    const queuedVersion = queue?.version(id);
    const mine = held();
    if (queuedVersion && (!mine || heldDrafts.isOwn(mine, queuedVersion))) return queuedVersion;
    const version = { stamp: remote?.value ? remote.updatedAt : null, conflict: mine !== null };
    if (mine) heldDrafts.own(mine, version);
    return version;
  };

  const toStored = (next: PingDraft): StoredDraft | null => {
    if (!next.text && next.attachments.length === 0) return null;
    const { groupMention } = pingGroupMentionFields(
      pingGroupMentionsIn(next.text, groups, next.picked),
    );
    // Never silently persist a hidden `replyTo` left over from a previous thread visit.
    const { groupMention: _, replyTo: __, ...rest } = next;
    return toWireDraft({ ...rest, ...(groupMention ? { groupMention } : {}) }, Date.now());
  };

  /** Shows the kept drafts once another one joined this editor's, so typing on can't replace it. */
  const showJoinedDrafts = (joined: StoredDraft | null) => {
    const edit = typed.current;
    if (!conflictKey || !joined || edit?.sync !== sync) return;
    if (heldDrafts.isOwn(joined, edit.version)) return;
    if (!heldDrafts.hasHeld(edit.version)) heldDrafts.hold(conflictKey, toStored(edit.value));
    typed.current = null;
    setEditing(null);
  };

  const persist = (next: PingDraft, version: DraftVersion) => {
    const value = toStored(next);
    if (conflictKey && (version.conflict || version.onSynced)) {
      heldDrafts.hold(conflictKey, value, version);
      showJoinedDrafts(held());
    }
    if (version.conflict) return;
    queue?.put(
      { id, value, expectedUpdatedAt: version.stamp },
      actions.saveDrafts,
      version,
      (reason) => {
        if (reason === "conflict" && conflictKey) heldDrafts.hold(conflictKey, value, version);
        actions.warnDraft(reason);
      },
    );
  };

  const adoptJoinedDrafts = useEffectEvent(showJoinedDrafts);
  useEffect(() => {
    adoptJoinedDrafts(conflict);
  }, [conflict]);

  const flushWaiting = useEffectEvent((snapshot: PingStateEntry<"drafts"> | null | undefined) => {
    if (!queue || snapshot === undefined) return;
    const savedBeforeSnapshot = preSnapshotDraftStore.get(place);
    const edit =
      typed.current?.sync === sync
        ? typed.current
        : savedBeforeSnapshot
          ? {
              sync: true,
              value: savedBeforeSnapshot,
              version: { stamp: null, conflict: conflict !== null },
            }
          : null;
    if ((!waiting.current && !savedBeforeSnapshot) || !edit) return;
    waiting.current = false;
    preSnapshotDraftStore.delete(place);
    const version = snapshot?.value ? { ...edit.version, conflict: true } : edit.version;
    if (typed.current?.sync === sync) typed.current = { ...edit, version };
    if (snapshot?.value) actions.warnDraft("conflict");
    persist(edit.value, version);
  });

  useEffect(() => {
    flushWaiting(remote);
  }, [remote]);

  const changeDraft = (
    update: Partial<PingDraft> | ((currentDraft: PingDraft) => Partial<PingDraft>),
  ) => {
    composerSubmitStore.noteEdit(place);
    const base = latest();
    const patch = typeof update === "function" ? update(base) : update;
    const next: PingDraft = { ...base, ...patch };
    const empty = !next.text && next.attachments.length === 0;
    const clearState = empty && !next.alsoToChannel;
    const version = editorVersion();
    typed.current = clearState ? null : { sync, value: next, version };
    setEditing(typed.current);
    if (!sync) {
      if (empty) activity.drafts.delete(key);
      else {
        const { alsoToChannel: _, ...local } = next;
        activity.drafts.set(key, local);
      }
      return;
    }
    if (remote === undefined && !version.conflict && version.stamp === null) {
      waiting.current = !empty;
      if (empty) preSnapshotDraftStore.delete(place);
      else preSnapshotDraftStore.set(place, next);
      return;
    }
    waiting.current = false;
    persist(next, version);
  };

  /** Clears only the submitted draft if no newer edit happened in this or a remounted composer (C2). */
  const clearAfterSubmit = (submitted: {
    readonly text: string;
    readonly attachmentShas: ReadonlySet<string>;
    readonly clearAttachments: boolean;
    readonly revision: number;
  }) => {
    const revisionMatches = composerSubmitStore.isCurrentRevision(place, submitted.revision);
    // The composer has gone (e.g. a tab switch) and the draft was edited in a new one: leave it.
    if (!mounted.current && !revisionMatches) return;
    changeDraft((currentDraft) =>
      clearSubmittedDraft(currentDraft, {
        text: submitted.text,
        attachmentShas: submitted.attachmentShas,
        clearAttachments: submitted.clearAttachments,
        revisionMatches,
      }),
    );
    // Another phone draft may have joined this one while it was being sent.
    if (conflictKey && revisionMatches) heldDrafts.dropSent(conflictKey, submitted);
  };

  const resolveConflict = (keepMine: boolean) => {
    if (!conflict || !conflictKey || remote === undefined) return;
    if (keepMine) {
      const version: DraftVersion = {
        stamp: remote?.value ? remote.updatedAt : null,
        onSynced: () => {
          heldDrafts.hold(conflictKey, null, version);
        },
      };
      heldDrafts.own(conflict, version);
      typed.current = { sync, value: current, version };
      persist(current, version);
    } else {
      typed.current = null;
      queue?.discard(id);
      heldDrafts.clear(conflictKey);
    }
    setEditing(typed.current);
  };

  return {
    place,
    current,
    latest,
    changeDraft,
    clearAfterSubmit,
    actions,
    hasConflict: conflict !== null && remote !== undefined,
    resolveConflict: conflict !== null && remote !== undefined ? resolveConflict : null,
  };
}
