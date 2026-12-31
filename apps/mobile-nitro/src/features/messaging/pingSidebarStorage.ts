import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import {
  type PingLayout,
  type PingSidebarItem,
  type PingSidebarSettings,
} from "@t3tools/client-runtime/state/ping-sidebar";
import {
  layoutChanges,
  mutedChange,
  readPingSidebar,
  type PingSidebarChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import {
  isEnvironmentRpcUnavailable,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isTeamRelayError, teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { MessagingConversationPrefs } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import { messagingLayout } from "@t3tools/client-runtime/state/team-relay-messaging-prefs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingFeature } from "@t3tools/contracts/pingFeatures";
import type { PingStateEntries, PingSyncStatus } from "@t3tools/contracts/pingState";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { showToast } from "../../ui/uikit.ts";
import { updatePingLayout } from "./messagingPrefsStore.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import {
  applySyncedMutedOverrides,
  createImportedScopesStore,
  PING_SIDEBAR_IMPORTED_FILE,
  runOneTimeSidebarImport,
} from "./pingSidebarStorage.logic.ts";

export { applySyncedMutedOverrides, createImportedScopesStore, runOneTimeSidebarImport };

const NOT_SYNCED = Atom.make((): PingStateEntries<"sidebar"> | null => null);
const NO_SYNC = Atom.make((): PingSyncStatus | null => null);
const NO_CONFIG = Atom.make((): ServerConfig | null => null);

export interface SyncedNitroPingSidebar {
  readonly entries: PingStateEntries<"sidebar">;
  readonly settings: PingSidebarSettings;
  readonly update: (changes: PingSidebarChanges) => void;
}

/** Shows a short auto-dismissing toast on Nitro. */
export function showBriefToast(message: string): void {
  const dismiss = showToast({
    message,
    actionTitle: "",
    onAction: () => undefined,
    onDismiss: () => undefined,
  });
  setTimeout(dismiss, 2400);
}

/** Current server config for `environmentId`, or null while unavailable. */
export function usePingServerConfig(environmentId: EnvironmentId | null): ServerConfig | null {
  return useAtomValue(
    environmentId === null ? NO_CONFIG : serverEnvironment.configValueAtom(environmentId),
  );
}

/** Whether a single Ping feature flag is turned on for `environmentId`. */
export function usePingFeature(environmentId: EnvironmentId | null, feature: PingFeature): boolean {
  const config = usePingServerConfig(environmentId);
  return isPingFeatureOn(config, feature);
}

/** Whether the current person on `environmentId` is a relay org admin. */
export function useIsPingOrgAdmin(environmentId: EnvironmentId): boolean {
  const statusResult = useAtomValue(teamRelayEnvironment.status({ environmentId, input: {} }));
  const status = AsyncResult.getOrElse(statusResult, () => null);
  const role = status?.identity?.orgRole ?? null;
  return role === "super_admin" || role === "admin";
}

const importedScopesStore = createImportedScopesStore({
  read: () => {
    try {
      return t3Platform().readCacheFileSync(PING_SIDEBAR_IMPORTED_FILE) ?? null;
    } catch {
      return null;
    }
  },
  write: (json) => t3Platform().writeCacheFile(PING_SIDEBAR_IMPORTED_FILE, json),
});

/**
 * Synced Ping sidebar state for Nitro:
 * - Flag OFF: returns device layout and writes only to `messagingPrefsStore` (no subscription).
 * - Flag ON: subscribes to the synced `sidebar` document, computes minimal diffs, and exposes
 *   `synced` once the server snapshot arrives.
 */
export function useNitroPingSidebar(
  environmentId: EnvironmentId,
  scope: string,
  prefs: MessagingConversationPrefs,
) {
  const m = useMessages();
  const on = usePingFeature(environmentId, "sidebar");
  const deviceLayout = messagingLayout(prefs, scope);
  const entries = useAtomValue(
    on ? teamRelayEnvironment.pingDocument(environmentId, "sidebar") : NOT_SYNCED,
  );
  const update = (changes: PingSidebarChanges) => {
    if (changes.length === 0) return;
    void runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.updatePingState,
      { environmentId, input: { doc: "sidebar", changes } },
      { reportFailure: false },
    ).then((result) => {
      if (result._tag !== "Success") {
        const detail = teamRelayFailure(squashAtomCommandFailure(result));
        showBriefToast(detail ?? m(msg("Couldn't save your sidebar.")));
      }
    });
  };
  const sidebar = entries ? readPingSidebar(entries) : null;
  const layout = sidebar?.layout ?? deviceLayout;
  const synced: SyncedNitroPingSidebar | null =
    entries && sidebar ? { entries, settings: sidebar.settings, update } : null;
  const change = (next: PingLayout) => {
    if (synced) {
      update(layoutChanges(synced.entries, layout, next));
    } else if (on) {
      showBriefToast(m(msg("Ping is still loading your sidebar. Try again in a moment.")));
    } else {
      updatePingLayout(scope, next);
    }
  };
  const syncMute = (key: string, muted: boolean) => {
    if (synced) update(mutedChange(key, muted));
  };
  const effectiveNotifyOverrides = applySyncedMutedOverrides(
    prefs.notifyOverrides,
    synced?.settings.muted,
  );
  return { on, layout, change, synced, syncMute, effectiveNotifyOverrides };
}

const importingScopes = new Set<string>();

/**
 * One-time import of this phone's sections, stars and mutes into the synced `sidebar` document.
 * Runs once per `(environmentId, pubkey)` scope, never deletes the device's own file.
 */
export function useNitroPingSidebarImport(
  environmentId: EnvironmentId,
  scope: string,
  synced: SyncedNitroPingSidebar | null,
  prefs: MessagingConversationPrefs,
  overview: TeamRelayChatOverview | null,
): void {
  const m = useMessages();
  const imported = useSyncExternalStore(
    importedScopesStore.subscribe,
    () => importedScopesStore.has(scope),
    () => importedScopesStore.has(scope),
  );
  const sync = useAtomValue(synced ? teamRelayEnvironment.pingSyncStatus(environmentId) : NO_SYNC);
  const entries = synced?.entries ?? null;
  const ready = !imported && overview !== null && (sync === "syncing" || sync === "unsupported");

  const runImport = useEffectEvent(
    async (currentEntries: PingStateEntries<"sidebar">, currentOverview: TeamRelayChatOverview) => {
      const outcome = await runOneTimeSidebarImport({
        scope,
        entries: currentEntries,
        deviceLayout: messagingLayout(prefs, scope),
        notifyOverrides: prefs.notifyOverrides,
        overview: currentOverview,
        store: importedScopesStore,
        inFlight: importingScopes,
        sendImport: async (changes) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            teamRelayEnvironment.updatePingState,
            { environmentId, input: { doc: "sidebar", changes, import: true } },
            { reportFailure: false },
          );
          if (result._tag === "Success") return { ok: true };
          const error = squashAtomCommandFailure(result);
          const unreachable =
            isEnvironmentRpcUnavailable(error) ||
            (isTeamRelayError(error) && error.reason === "unreachable");
          const detail = teamRelayFailure(error);
          if (!unreachable) {
            showBriefToast(detail ?? m(msg("Couldn't bring over this device's sections.")));
          }
          return { ok: false, unreachable, error: detail };
        },
      });
      return outcome;
    },
  );

  useEffect(() => {
    if (ready && entries !== null && overview !== null) void runImport(entries, overview);
  }, [ready, entries, overview]);
}

/** Sections currently revealing their inactive conversations on this phone until restart. */
const revealedByScope = new Map<string, ReadonlySet<string>>();
const revealedListeners = new Set<() => void>();
const EMPTY_SET: ReadonlySet<string> = new Set();

export function toggleRevealedSection(scope: string, sectionId: string): void {
  const next = new Set(revealedByScope.get(scope));
  if (!next.delete(sectionId)) next.add(sectionId);
  revealedByScope.set(scope, next);
  for (const listener of revealedListeners) listener();
}

export function useRevealedSections(scope: string): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      revealedListeners.add(listener);
      return () => revealedListeners.delete(listener);
    },
    () => revealedByScope.get(scope) ?? EMPTY_SET,
    () => EMPTY_SET,
  );
}

type DrawnSections = ReadonlyArray<{
  readonly rows: ReadonlyArray<PingSidebarItem & { readonly key: string }>;
}>;

/** The conversation list currently drawn on screen, by scope, for iPad keyboard navigation. */
const drawnSectionsByScope = new Map<string, DrawnSections>();

export function getDrawnPingSections(scope: string): DrawnSections | undefined {
  return drawnSectionsByScope.get(scope);
}

export function useDrawnPingSections(scope: string, sections: DrawnSections): void {
  useEffect(() => {
    drawnSectionsByScope.set(scope, sections);
    return () => {
      if (drawnSectionsByScope.get(scope) === sections) drawnSectionsByScope.delete(scope);
    };
  }, [scope, sections]);
}

/** Requests a Ping view change from a conversation screen (e.g. /mentions or keyboard shortcut). */
const viewRequestListeners = new Set<(view: string) => void>();

export function requestPingView(view: string): void {
  for (const listener of viewRequestListeners) listener(view);
}

export function usePingViewRequests(onRequest: (view: string) => void): void {
  const handle = useEffectEvent(onRequest);
  useEffect(() => {
    const listener = (view: string) => handle(view);
    viewRequestListeners.add(listener);
    return () => {
      viewRequestListeners.delete(listener);
    };
  }, []);
}

/** Marks every conversation read on `environmentId` (only available while `shortcuts` is on). */
export async function markAllPingRead(
  environmentId: EnvironmentId,
  fallbackError: string,
): Promise<boolean> {
  const result = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.chatAction,
    { environmentId, input: { _tag: "markAllRead" } },
    { reportFailure: false },
  );
  if (result._tag !== "Success") {
    const detail = teamRelayFailure(squashAtomCommandFailure(result));
    showBriefToast(detail ?? fallbackError);
    return false;
  }
  return true;
}
