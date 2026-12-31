import { inboxPeople, participates } from "@t3tools/client-runtime/state/ping-inbox";
import type { PingLayout } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  importChanges,
  mutedChange,
  type PingSidebarChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import {
  messagingSections,
  pingSidebarRows,
  type MessagingTimelineItem,
  type PingRow,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { MessagingConversationNotify } from "@t3tools/contracts/settings";
import type {
  TeamRelayChatChannel,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
} from "@t3tools/contracts/teamRelayChat";

export const PING_SIDEBAR_IMPORTED_FILE = "ping-sidebar-imported.json";
export const PING_MUTES_IMPORTED_FILE = "ping-mutes-imported.json";

/**
 * Every conversation key belonging to this account from its complete `overview` (never from a
 * search-filtered list). Includes joined/archived channels, DMs, and confidential peers.
 */
export function accountConversationKeys(overview: TeamRelayChatOverview): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const section of messagingSections(overview)) {
    for (const row of section.rows) {
      if (row.joined || row.archived) keys.add(row.key);
    }
  }
  return keys;
}

/**
 * Builds the Nitro inbox rows from the shared `pingSidebarRows` order and unread/fresh rules
 * (alphabetical channels, recency DMs, no phone pin order, unjoined channels omitted, live
 * messages preserving `fresh` against the unmodified overview), adding phone display fields
 * (`preview`, `avatar`, `presence`, `badge`, etc.) afterwards.
 */
export function nitroSyncedInboxRows(
  overview: TeamRelayChatOverview,
  phoneRows: readonly PingRow[],
  overrides: Readonly<Record<string, MessagingConversationNotify>>,
  pings: Readonly<Record<string, number>> | undefined,
  muted: ReadonlyMap<string, boolean> | undefined,
  selected: string | null = null,
  mutedMentions = false,
): readonly (PingRow & { readonly fresh: boolean; readonly mutedMentions?: boolean })[] {
  const byKey = new Map(phoneRows.map((row) => [row.key, row]));
  const seen = new Set<string>();
  const active = pingSidebarRows(
    overview,
    overrides,
    selected,
    pings,
    muted,
    mutedMentions,
  ).flatMap((shared) => {
    const phone = byKey.get(shared.key);
    if (!phone) return [];
    seen.add(shared.key);
    return [
      {
        ...phone,
        muted: shared.muted,
        ...(shared.mutedMentions ? { mutedMentions: true } : undefined),
        unreadCount: shared.unreadCount,
        mentionCount: shared.mentionCount,
        fresh: shared.fresh,
        lastActivityAt: shared.lastActivityAt,
        badge: shared.key === selected ? "" : phone.badge || (shared.fresh ? "•" : ""),
      },
    ];
  });
  // Keep archived joined conversations available in the Archived section and its search.
  const archived = phoneRows
    .filter((row) => row.archived && !seen.has(row.key))
    .map((row) => ({
      ...row,
      muted: muted?.get(row.key) ?? overrides[row.key] === "nothing",
      ...(mutedMentions ? { mutedMentions: true } : undefined),
      fresh: false,
    }));
  return [...active, ...archived];
}

/**
 * Routes a mute toggle cleanly between device storage (when `sidebar` sync is off) and the synced
 * `sidebar` document (when `sidebar` sync is on). Never mutates the phone's own mute when sync is
 * on, and never falls back to a local-only edit while the synced document is still loading.
 */
export function applyNitroMuteChoice(input: {
  readonly sidebarOn: boolean;
  readonly synced: boolean;
  readonly key: string;
  readonly nextMuted: boolean;
  readonly syncMute: (key: string, muted: boolean) => void;
  readonly flipLocal: () => void;
  readonly onLoading: () => void;
}): "synced" | "local" | "loading" {
  if (!input.sidebarOn) {
    input.flipLocal();
    return "local";
  }
  if (!input.synced) {
    input.onLoading();
    return "loading";
  }
  input.syncMute(input.key, input.nextMuted);
  return "synced";
}

/**
 * Routes a notification level choice (`all` / `mentions` / `nothing`) without flipping the phone's
 * own mute setting while `sidebar` sync is enabled.
 */
export function applyNitroNotifyChoice(input: {
  readonly sidebarOn: boolean;
  readonly synced: boolean;
  readonly key: string;
  readonly level: MessagingConversationNotify;
  readonly deviceOverride: MessagingConversationNotify | undefined;
  readonly syncMute: (key: string, muted: boolean) => void;
  readonly updateLocalLevel: (level: MessagingConversationNotify) => void;
  readonly onLoading: () => void;
}): "synced" | "local" | "loading" {
  if (!input.sidebarOn) {
    input.updateLocalLevel(input.level);
    return "local";
  }
  if (!input.synced) {
    input.onLoading();
    return "loading";
  }
  input.syncMute(input.key, input.level === "nothing");
  return "synced";
}

/** Matches server `PingWebhooks.ts:157-167` create rules so the button never appears where refused. */
export function canCreateChannelWebhook(channel: TeamRelayChatChannel): boolean {
  if (!channel.member) return false;
  if (channel.kind !== "public" && channel.kind !== "private") return false;
  if (channel.archived || channel.webhookRestriction === "archived") return false;
  if (channel.webhookRestriction === "admins") return false;
  if (channel.posting === "admins" && !channel.admin) return false;
  return true;
}

/**
 * Combines device notification overrides with synced mute entries from the `sidebar` document.
 * Leaves device overrides completely untouched when `syncedMuted` is undefined (flag off).
 */
export function applySyncedMutedOverrides(
  notifyOverrides: Readonly<Record<string, MessagingConversationNotify>>,
  syncedMuted: ReadonlyMap<string, boolean> | undefined,
): Readonly<Record<string, MessagingConversationNotify>> {
  if (syncedMuted === undefined || syncedMuted.size === 0) return notifyOverrides;
  const merged: Record<string, MessagingConversationNotify> = { ...notifyOverrides };
  for (const [key, isMuted] of syncedMuted) {
    if (isMuted) {
      merged[key] = "nothing";
    } else if (merged[key] === "nothing") {
      delete merged[key];
    }
  }
  return merged;
}

export interface ImportedScopesDevice {
  readonly read: () => string | null;
  readonly write: (json: string) => Promise<void>;
}

/**
 * Persists which `(environmentId, pubkey)` scopes have completed their one-time sidebar import
 * on this phone. Separate from `messaging-prefs.json` so the device's own layout is never deleted.
 */
export function createImportedScopesStore(device: ImportedScopesDevice) {
  let loaded = false;
  let scopes = new Set<string>();
  let lastWrite: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  const load = () => {
    if (loaded) return;
    loaded = true;
    try {
      const raw = device.read();
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        scopes = new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
      }
    } catch {
      scopes = new Set();
    }
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    has(scope: string): boolean {
      load();
      return scopes.has(scope);
    },
    mark(scope: string): Promise<void> {
      load();
      if (scopes.has(scope)) return Promise.resolve();
      scopes = new Set([...scopes, scope]);
      notify();
      const json = JSON.stringify([...scopes]);
      const write = lastWrite.then(() => device.write(json));
      lastWrite = write.catch(() => undefined);
      return write.catch(() => undefined);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Pure decision for one-time import execution; easy to test without React or network.
 * Always derives the account's complete conversation set from `overview` (never a searched list)
 * and filters phone-wide `pinnedConversations` to keys this account actually has.
 */
export async function runOneTimeSidebarImport(input: {
  readonly scope: string;
  readonly entries: PingStateEntries<"sidebar">;
  readonly deviceLayout: PingLayout;
  readonly notifyOverrides: Readonly<Record<string, MessagingConversationNotify>>;
  readonly overview: TeamRelayChatOverview;
  readonly store: ReturnType<typeof createImportedScopesStore>;
  readonly inFlight: Set<string>;
  readonly sendImport: (
    changes: PingSidebarChanges,
  ) => Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly unreachable: boolean; readonly error: string | null }
  >;
}): Promise<"skipped" | "empty" | "imported" | "unreachable" | "failed"> {
  if (input.store.has(input.scope) || input.inFlight.has(input.scope)) return "skipped";
  const accountKeys = accountConversationKeys(input.overview);
  const scopedLayout: PingLayout = {
    ...input.deviceLayout,
    pinnedConversations: input.deviceLayout.pinnedConversations.filter((key) =>
      accountKeys.has(key),
    ),
  };
  const mutedHere = [...accountKeys].filter((key) => input.notifyOverrides[key] === "nothing");
  const changes = importChanges(input.entries, scopedLayout, mutedHere);
  if (changes.length === 0) {
    await input.store.mark(input.scope);
    return "empty";
  }
  input.inFlight.add(input.scope);
  try {
    const result = await input.sendImport(changes);
    if (result.ok) {
      await input.store.mark(input.scope);
      return "imported";
    }
    return result.unreachable ? "unreachable" : "failed";
  } finally {
    input.inFlight.delete(input.scope);
  }
}

/**
 * One-time mutes-only import for when `notifications` is turned on while `sidebar` is still off.
 * Uses a separate marker store so turning `sidebar` on later still imports custom sections & stars.
 */
export async function runOneTimeMutesImport(input: {
  readonly scope: string;
  readonly entries: PingStateEntries<"sidebar">;
  readonly notifyOverrides: Readonly<Record<string, MessagingConversationNotify>>;
  readonly overview: TeamRelayChatOverview;
  readonly store: ReturnType<typeof createImportedScopesStore>;
  readonly inFlight: Set<string>;
  readonly sendImport: (
    changes: PingSidebarChanges,
  ) => Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly unreachable: boolean; readonly error: string | null }
  >;
}): Promise<"skipped" | "empty" | "imported" | "unreachable" | "failed"> {
  if (input.store.has(input.scope) || input.inFlight.has(input.scope)) return "skipped";
  const accountKeys = accountConversationKeys(input.overview);
  const changes = [...accountKeys]
    .filter(
      (key) =>
        input.notifyOverrides[key] === "nothing" && !Object.hasOwn(input.entries, `mute:${key}`),
    )
    .flatMap((key) => mutedChange(key, true));
  if (changes.length === 0) {
    await input.store.mark(input.scope);
    return "empty";
  }
  input.inFlight.add(input.scope);
  try {
    const result = await input.sendImport(changes);
    if (result.ok) {
      await input.store.mark(input.scope);
      return "imported";
    }
    return result.unreachable ? "unreachable" : "failed";
  } finally {
    input.inFlight.delete(input.scope);
  }
}

export interface ThreadFollowSummary {
  readonly id: string;
  readonly rootId: string;
  readonly following: boolean;
  readonly readAt: number;
  readonly lastAt: number;
}

/**
 * Builds a single-pass O(N) index of thread follow state keyed by thread root ID, so rendering
 * every visible message in a timeline is O(1) instead of rescanning the full timeline per row.
 * Replies posted with `alsoToChannel` resolve to their `rootId`, never their own reply ID.
 */
export function buildThreadFollowIndex(input: {
  readonly entries: PingStateEntries<"threads"> | null;
  readonly groupId: string;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly overview: TeamRelayChatOverview;
}): ReadonlyMap<string, ThreadFollowSummary> {
  const byRoot = new Map<string, TeamRelayChatMessage[]>();
  for (const item of input.items) {
    if (item.kind !== "message") continue;
    const rootId = item.message.rootId ?? item.message.id;
    const bucket = byRoot.get(rootId);
    if (bucket) bucket.push(item.message);
    else byRoot.set(rootId, [item.message]);
  }
  const mine = inboxPeople(input.overview).mine;
  const index = new Map<string, ThreadFollowSummary>();
  for (const [rootId, threadMessages] of byRoot) {
    const id = `${input.groupId}:${rootId}`;
    const entry = input.entries?.[id]?.value;
    const importedRead = input.entries?.[`read:${id}`]?.value;
    const following =
      entry && "follow" in entry && entry.follow !== undefined
        ? entry.follow
        : participates(mine, threadMessages);
    const entryReadAt = entry && "readAt" in entry ? (entry.readAt ?? 0) : 0;
    const importedReadAt =
      importedRead && "readAt" in importedRead ? (importedRead.readAt ?? 0) : 0;
    const lastAt = (threadMessages.at(-1)?.createdAt ?? 0) * 1000;
    index.set(rootId, {
      id,
      rootId,
      following,
      readAt: Math.max(entryReadAt, importedReadAt),
      lastAt,
    });
  }
  return index;
}

/** Computes follow state for one message (resolving an `alsoToChannel` reply to its `rootId`). */
export function threadFollowForMessage(input: {
  readonly entries: PingStateEntries<"threads"> | null;
  readonly groupId: string;
  readonly messageId: string;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly overview: TeamRelayChatOverview;
}): ThreadFollowSummary {
  const target = input.items.find(
    (item) => item.kind === "message" && item.message.id === input.messageId,
  );
  const rootId =
    target?.kind === "message" ? (target.message.rootId ?? target.message.id) : input.messageId;
  const index = buildThreadFollowIndex(input);
  const found = index.get(rootId);
  if (found) return found;
  const id = `${input.groupId}:${rootId}`;
  const entry = input.entries?.[id]?.value;
  const importedRead = input.entries?.[`read:${id}`]?.value;
  return {
    id,
    rootId,
    following: entry && "follow" in entry && entry.follow !== undefined ? entry.follow : false,
    readAt: Math.max(
      entry && "readAt" in entry ? (entry.readAt ?? 0) : 0,
      importedRead && "readAt" in importedRead ? (importedRead.readAt ?? 0) : 0,
    ),
    lastAt: 0,
  };
}
