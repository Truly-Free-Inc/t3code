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
} from "../../../../../packages/client-runtime/src/state/pingMobileSidebar";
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
  const enabled = usePingFeatures(environmentId)("sidebar");
  const allowed = useAtomValue(teamRelayEnvironment.updatePingState.permissionAtom(environmentId));
  const device = useMessagingPrefs();
  const scope = pingScope(environmentId, overview?.me ?? "");
  const entries = useAtomValue(
    enabled && allowed ? teamRelayEnvironment.pingDocument(environmentId, "sidebar") : off,
  );
  const sync = useAtomValue(entries ? teamRelayEnvironment.pingSyncStatus(environmentId) : off);
  const save = usePingUpdate(environmentId);
  const { layout, prefs, settings } = phoneSidebar(device, scope, entries);
  const bringOver = useEffectEvent(() => {
    if (!overview || !entries || imported.has(scope) || importing.has(scope)) return;
    importing.add(scope);
    const migrate = async () => {
      const marker = new File(Paths.document, "ping-import-" + encodeURIComponent(scope));
      if (!marker.exists) {
        const keys = new Set(
          messagingSections(overview).flatMap((s) => s.rows.map((row) => row.key)),
        );
        const input = phoneSidebarImport(entries, device, scope, keys);
        if (input.changes.length && (await save(input)) !== "saved") return;
        marker.create({ overwrite: true });
      }
      imported.add(scope);
    };
    void migrate()
      .catch(() => {
        Dialog.alert(
          gt`Couldn't record the sidebar import`,
          gt`Your settings are still on this phone.`,
        );
      })
      .finally(() => importing.delete(scope));
  });
  const ready = !!overview && !!entries && sync !== null && sync !== "offline";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- migrate once when the first account snapshot arrives, also on direct links.
  useEffect(() => {
    if (ready && !imported.has(scope)) void bringOver();
  }, [scope, ready]);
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
    if (enabled) {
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
