import { useAtomValue } from "@effect/atom-react";
import {
  moveConversation,
  pingScope,
  type PingLayout,
} from "@t3tools/client-runtime/state/ping-sidebar";
import {
  layoutChanges,
  mutedChange,
  type PingSidebarChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import { messagingSections } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MessagingConversationNotify } from "@t3tools/contracts/settings";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { File, Paths } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import {
  phoneSidebar,
  phoneSidebarImport,
} from "@t3tools/client-runtime/state/ping-mobile-sidebar";
import * as Dialog from "../../components/ui/Dialog";
import {
  flipConversationMute,
  flipPinnedConversation,
  updateConversationNotifyLevel,
  updatePingLayout,
  useMessagingPrefs,
} from "./messagingPrefsStore";
import { teamRelayEnvironment, usePingFeatures, usePingUpdate } from "./messagingState";

const off = Atom.make(() => null);
const importing = new Set<string>();
const imported = new Set<string>();

export function usePingSidebar(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview | null,
) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const enabled = on("sidebar");
  const syncMutes = enabled || on("notifications");
  const allowed = useAtomValue(teamRelayEnvironment.updatePingState.permissionAtom(environmentId));
  const device = useMessagingPrefs();
  const scope = pingScope(environmentId, overview?.me ?? "");
  const entries = useAtomValue(
    syncMutes && allowed ? teamRelayEnvironment.pingDocument(environmentId, "sidebar") : off,
  );
  const sync = useAtomValue(entries ? teamRelayEnvironment.pingSyncStatus(environmentId) : off);
  const save = usePingUpdate(environmentId);
  const { layout, prefs, settings } = phoneSidebar(device, scope, entries, enabled);
  const importId = (enabled ? "all:" : "mutes:") + scope;
  const bringOver = useEffectEvent(() => {
    if (!overview || !entries || imported.has(importId) || importing.has(importId)) return;
    importing.add(importId);
    const migrate = async () => {
      const marker = new File(Paths.document, "ping-import-" + encodeURIComponent(scope));
      // Older empty markers mean the full layout was imported. A mutes-only
      // import still leaves sections and stars to migrate if Sidebar is enabled later.
      const layoutPending = marker.exists && marker.textSync() === "mutes";
      if (!marker.exists || (enabled && layoutPending)) {
        const keys = new Set(
          messagingSections(overview).flatMap((s) => s.rows.map((row) => row.key)),
        );
        const input = phoneSidebarImport(
          entries,
          device,
          scope,
          keys,
          !enabled ? "mutes" : layoutPending ? "layout" : "all",
        );
        if (input.changes.length && (await save(input)) !== "saved") return;
        if (enabled || !marker.exists) {
          marker.create({ overwrite: true });
          if (!enabled) marker.write("mutes");
        }
      }
      imported.add(importId);
    };
    void migrate()
      .catch(() => {
        Dialog.alert(
          gt`Couldn't record the sidebar import`,
          gt`Your settings are still on this phone.`,
        );
      })
      .finally(() => importing.delete(importId));
  });
  const ready = !!overview && !!entries && sync !== null && sync !== "offline";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- migrate once when the first account snapshot arrives, also on direct links.
  useEffect(() => {
    if (ready && !imported.has(importId)) void bringOver();
  }, [importId, ready]);
  const update = (changes: PingSidebarChanges) => {
    if (!entries) {
      Dialog.alert(
        gt`Sidebar unavailable`,
        allowed
          ? gt`Try again when syncing finishes.`
          : gt`You don't have permission to change this sidebar.`,
      );
    } else if (changes.length) void save({ doc: "sidebar", changes });
  };
  const change = (next: PingLayout) => {
    if (!enabled) updatePingLayout(scope, next);
    else update(entries ? layoutChanges(entries, layout, next) : []);
  };
  const pin = (key: string) => {
    if (!enabled) flipPinnedConversation(key);
    else
      change(
        moveConversation(layout, key, layout.pinnedConversations.includes(key) ? null : "pinned"),
      );
  };
  const mute = (
    { key, kind }: Pick<Parameters<typeof flipConversationMute>[0], "key" | "kind">,
    level?: MessagingConversationNotify,
  ) => {
    const input = { key, kind, global: "dms-and-mentions" as const };
    const muted = prefs.notifyOverrides[key] === "nothing";
    if (syncMutes) {
      if (!entries) return update([]);
      const next = level ? level === "nothing" : !muted;
      if (next !== muted) update(mutedChange(key, next));
      if (!level || next) return;
    }
    if (level) updateConversationNotifyLevel({ ...input, level });
    else flipConversationMute(input);
  };
  return {
    prefs,
    layout,
    scope,
    change,
    mute,
    pin,
    synced: entries && settings ? { entries, settings, update } : null,
  };
}
export type MobileSidebar = NonNullable<ReturnType<typeof usePingSidebar>["synced"]>;
