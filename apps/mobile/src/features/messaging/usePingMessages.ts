import { useAtomValue } from "@effect/atom-react";
import { savedItem, savedMessages, setReminder } from "@t3tools/client-runtime/state/ping-later";
import { pingActivity, pingScope } from "@t3tools/client-runtime/state/ping-sidebar";
import { messagingSections } from "@t3tools/client-runtime/state/team-relay-messaging";
import {
  messageReference,
  reminderTargetTimestamp,
  type ReminderPreset,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateUpdate } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview, TeamRelayChatMessage } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { File, Paths } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import {
  phoneLaterImport,
  phoneDraftImport,
} from "../../../../../packages/client-runtime/src/state/pingMobileMessages";
import * as Dialog from "../../components/ui/Dialog";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { runtime } from "../../lib/runtime";
import { flipSavedMessage, remindAboutMessage, useMessagingPrefs } from "./messagingPrefsStore";
import { teamRelayEnvironment as relay, usePingFeatures, usePingUpdate } from "./messagingState";

export const noDocument = Atom.make(null);
const importing = new Set<string>();
const imported = new Set<string>();

export function usePingMessages(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview | null,
) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const allowed = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const later = on("later") && allowed;
  const drafts = on("drafts") && allowed;
  const scheduled = on("scheduledSend") && allowed;
  const scope = pingScope(environmentId, overview?.me ?? "");
  const activity = useAtomValue(pingActivity(scope));
  const device = useMessagingPrefs();
  const items = useAtomValue(later ? relay.pingDocument(environmentId, "later") : noDocument);
  const writing = useAtomValue(drafts ? relay.pingDocument(environmentId, "drafts") : noDocument);
  const status = useAtomValue(later || drafts ? relay.pingSyncStatus(environmentId) : noDocument);
  const save = usePingUpdate(environmentId);
  const migrate = useEffectEvent(() => {
    if (!overview) return;
    const copy = (doc: "later" | "drafts", make: () => PingStateUpdate) => {
      const key = doc + "-" + encodeURIComponent(scope);
      if (importing.has(key) || imported.has(key)) return;
      importing.add(key);
      const run = async () => {
        const marker = new File(Paths.document, "ping-import-" + key);
        if (!marker.exists) {
          const input = make();
          if (input.changes.length && (await save(input)) !== "saved") return;
          marker.create({ overwrite: true });
        }
        imported.add(key);
      };
      void run()
        .catch(() =>
          Dialog.alert(gt`Couldn't record the import. Your items are still on this phone.`),
        )
        .finally(() => importing.delete(key));
    };
    if (items)
      copy("later", () =>
        phoneLaterImport(
          device,
          new Set(messagingSections(overview).flatMap((s) => s.rows.map((r) => r.key))),
          items,
          Date.now(),
        ),
      );
    if (writing)
      copy("drafts", () => phoneDraftImport(activity.drafts.entries(), writing, Date.now()));
  });
  const gotItems = !!items;
  const gotWriting = !!writing;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- migrate the phone file only after the corresponding account document arrives.
  useEffect(() => {
    if (status && status !== "offline") {
      if (gotWriting) activity.drafts.queue.retryNow();
      if (gotItems || gotWriting) migrate();
    }
  }, [status, gotItems, gotWriting, activity]);
  return { later, drafts, scheduled, items, writing, activity, save, device };
}

export function useMessageSaves(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview,
  conversationKey: string,
  toast: (text: string) => void,
  failure: (text: string) => void,
) {
  const gt = useGT();
  const { later, items, save, device } = usePingMessages(environmentId, overview);
  const savedIds = new Set(
    (later ? savedMessages(items ?? {}) : device.savedMessages).map((e) => e.messageId),
  );
  const update = async (message: TeamRelayChatMessage, preset?: ReminderPreset) => {
    const nowMs = Date.now();
    const ref = messageReference({ message, conversationKey, overview });
    const entry = { ...ref, savedAt: nowMs };
    const title = gt`Reminder: ${{ name: ref.author }}`;
    const body = ref.excerpt || gt`Open the message`;
    const at = preset ? reminderTargetTimestamp(preset, nowMs) : null;
    if (at !== null && (!later || conversationKey.startsWith("c:"))) {
      const ok = await remindAboutMessage({
        environmentId,
        nowMs,
        reminder: { ...ref, remindAt: at },
        title,
        body,
      });
      if (ok) toast(gt`Reminder set`);
      else failure(gt`Turn on notifications for The Hub to get reminders.`);
      return;
    }
    if (!later) {
      toast(flipSavedMessage(entry) ? gt`Saved` : gt`Removed from saved`);
      return;
    }
    if (!items) return failure(gt`Wait for Later to finish syncing.`);
    if (at !== null) void runtime.runPromiseExit(requestAgentNotificationPermission);
    const existing = items[message.id];
    const current = existing?.value ?? savedItem(entry);
    const value = at !== null ? setReminder(current, at) : existing?.value ? null : current;
    if (
      (await save({
        doc: "later",
        changes: [
          { id: message.id, value, expectedUpdatedAt: existing?.value ? existing.updatedAt : null },
        ],
      })) === "saved"
    )
      toast(at !== null ? gt`Reminder set` : value ? gt`Saved` : gt`Removed from saved`);
  };
  return {
    savedIds,
    toggleSave: (message: TeamRelayChatMessage) => void update(message),
    setReminder: update,
  };
}
