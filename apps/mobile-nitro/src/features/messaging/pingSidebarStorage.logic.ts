import { inboxPeople, participates } from "@t3tools/client-runtime/state/ping-inbox";
import type { PingLayout } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  importChanges,
  type PingSidebarChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import type { MessagingTimelineItem } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { MessagingConversationNotify } from "@t3tools/contracts/settings";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";

export const PING_SIDEBAR_IMPORTED_FILE = "ping-sidebar-imported.json";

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

/** Pure decision for one-time import execution; easy to test without React or network. */
export async function runOneTimeSidebarImport(input: {
  readonly scope: string;
  readonly entries: PingStateEntries<"sidebar">;
  readonly deviceLayout: PingLayout;
  readonly notifyOverrides: Readonly<Record<string, MessagingConversationNotify>>;
  readonly conversationKeys: ReadonlyArray<string>;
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
  const mutedHere = input.conversationKeys.filter(
    (key) => input.notifyOverrides[key] === "nothing",
  );
  const changes = importChanges(input.entries, input.deviceLayout, mutedHere);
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

/** Computes follow state for a message row in a channel timeline from the already-loaded `threads` doc. */
export function threadFollowForMessage(input: {
  readonly entries: PingStateEntries<"threads"> | null;
  readonly groupId: string;
  readonly messageId: string;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly overview: TeamRelayChatOverview;
}): {
  readonly id: string;
  readonly following: boolean;
  readonly readAt: number;
  readonly lastAt: number;
} {
  const id = `${input.groupId}:${input.messageId}`;
  const entry = input.entries?.[id]?.value;
  const importedRead = input.entries?.[`read:${id}`]?.value;
  const threadMessages = input.items.flatMap((item) =>
    item.kind === "message" &&
    (item.id === input.messageId || item.message.rootId === input.messageId)
      ? [item.message]
      : [],
  );
  const following =
    entry && "follow" in entry && entry.follow !== undefined
      ? entry.follow
      : participates(inboxPeople(input.overview).mine, threadMessages);
  const entryReadAt = entry && "readAt" in entry ? (entry.readAt ?? 0) : 0;
  const importedReadAt = importedRead && "readAt" in importedRead ? (importedRead.readAt ?? 0) : 0;
  const lastAt = (threadMessages.at(-1)?.createdAt ?? 0) * 1000;
  return {
    id,
    following,
    readAt: Math.max(entryReadAt, importedReadAt),
    lastAt,
  };
}
