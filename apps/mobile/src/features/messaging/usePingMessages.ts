import { useAtom, useAtomValue } from "@effect/atom-react";
import { draftDestination } from "@t3tools/client-runtime/state/ping-drafts";
import { savedItem, savedMessages, setReminder } from "@t3tools/client-runtime/state/ping-later";
import { pingActivity, pingScope } from "@t3tools/client-runtime/state/ping-sidebar";
import { messagingSections } from "@t3tools/client-runtime/state/team-relay-messaging";
import {
  messageReference,
  reminderTargetTimestamp,
  type ReminderPreset,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingDraft as WireDraft } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview, TeamRelayChatMessage } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { File, Paths } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import {
  phoneCurrentDrafts,
  phoneLaterImport,
  phoneDraftImport,
  pendingPhoneDrafts,
} from "@t3tools/client-runtime/state/ping-mobile-messages";
import * as Dialog from "../../components/ui/Dialog";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { runtime } from "../../lib/runtime";
import { importedAlarms, pendingAlarms } from "./pingPhoneAlarms";
import { flipSavedMessage, remindAboutMessage, useMessagingPrefs } from "./messagingPrefsStore";
import {
  teamRelayEnvironment as relay,
  usePingFeatures,
  usePingUpdate,
  usePingWrite,
} from "./messagingState";

export const noDocument = Atom.make(null);
export const phoneConflicts = Atom.family((_scope: string) =>
  Atom.make<ReadonlyMap<string, WireDraft>>(new Map()).pipe(Atom.keepAlive),
);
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
  const write = usePingWrite(environmentId);
  const [conflicts, setConflicts] = useAtom(phoneConflicts(scope));
  const migrate = useEffectEvent(() => {
    if (!overview) return;
    const copy = (doc: "later" | "drafts", make: () => Promise<string | false>) => {
      const key = doc + "-" + encodeURIComponent(scope);
      if (importing.has(key) || (doc === "later" && imported.has(key))) return;
      importing.add(key);
      const run = async () => {
        if (doc === "drafts") {
          await make();
          return;
        }
        const marker = new File(Paths.document, "ping-import-" + key);
        if (!marker.exists) {
          const data = await make();
          if (data === false) return;
          const checkpoint = pendingAlarms(scope);
          await checkpoint.write(data);
          await checkpoint.move(marker);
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
      copy("later", async () => {
        const accepted = importedAlarms(scope);
        const {
          input,
          reminders,
          imported: alarms,
        } = phoneLaterImport(
          device,
          new Set(messagingSections(overview).flatMap((s) => s.rows.map((r) => r.key))),
          items,
          Date.now(),
          accepted,
        );
        const planned = new Map(alarms);
        const checkpoint = pendingAlarms(scope);
        for (const changes of [input, reminders]) {
          if (!changes.changes.length) continue;
          const result = await write({ ...changes, me: overview.me }, false, true);
          if (typeof result === "string" || result.doc !== "later") return false;
          for (const { id, value } of result.entries)
            if (value?.remindAt && planned.get(id) === value.remindAt)
              accepted.set(id, value.remindAt);
          await checkpoint.write(JSON.stringify(Array.from(accepted)));
        }
        return JSON.stringify(Array.from(accepted));
      });
    const source = pendingPhoneDrafts(activity.drafts.entries(), !!writing);
    if (writing && source.length)
      copy("drafts", async () => {
        const { input, conflicts: held } = phoneDraftImport(source, writing, Date.now());
        if (input.changes.length) {
          const result = await write({ ...input, me: overview.me });
          if (typeof result === "string" || result.doc !== "drafts") return false;
          const synced = new Map(result.entries.map((e) => [e.id, e.value]));
          for (const { id, value } of input.changes)
            if (value && synced.get(id)?.text !== value.text) held.push({ id, value });
        }
        if (held.length)
          setConflicts(
            (previous) =>
              new Map([...previous, ...held.map(({ id, value }) => [id, value] as const)]),
          );
        for (const [key, draft] of source)
          if (activity.drafts.get(key) === draft) activity.drafts.delete(key);
        return "";
      });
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
  return {
    later,
    drafts,
    scheduled,
    items,
    writing,
    activity,
    save,
    device,
    conflicts,
    setConflicts,
  };
}

export function usePingDraftRows({
  activity,
  writing,
  conflicts,
  drafts,
}: ReturnType<typeof usePingMessages>) {
  const { queue } = activity.drafts;
  const pending = useSyncExternalStore(queue.subscribe, queue.changes);
  return drafts ? phoneCurrentDrafts(writing, pending, conflicts) : [];
}

export function useMessageSaves(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview,
  conversationKey: string,
  toast: (text: string) => void,
  failure: (text: string) => void,
) {
  const gt = useGT();
  const { later, items, save, device, drafts, activity, writing, conflicts } = usePingMessages(
    environmentId,
    overview,
  );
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
    if (at !== null && !later) {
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
    if (at !== null) await runtime.runPromiseExit(requestAgentNotificationPermission);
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
    // Keyboard navigation only needs the current rows when a key is pressed.
    readDraftKeys: () =>
      new Set([
        ...activity.read().drafts.map((d) => d.key),
        ...(drafts
          ? phoneCurrentDrafts(writing, activity.drafts.queue.changes(), conflicts).map(
              ({ id }) => draftDestination(id).key,
            )
          : []),
      ]),
    toggleSave: (message: TeamRelayChatMessage) => void update(message),
    setReminder: update,
  };
}
