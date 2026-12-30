import { useAtomValue } from "@effect/atom-react";
import { savedItem, savedMessages, setReminder } from "@t3tools/client-runtime/state/ping-later";
import { toWireDraft, wireDraftId } from "@t3tools/client-runtime/state/ping-drafts";
import type { PingActivity } from "@t3tools/client-runtime/state/ping-sidebar";
import type { SavedMessagingItem } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateUpdate } from "@t3tools/contracts/pingState";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import {
  useLocalStorage,
  readLocalStorageValue,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../../ui/dialog";
import { toastManager } from "../../ui/toast";
import { PingTimePicker, usePingActions } from "./PingSchedule";

const off = Atom.make(null);

export function useLaterMessages(environmentId: EnvironmentId) {
  const gt = useGT();
  const { later, save } = usePingActions(environmentId);
  const entries = useAtomValue(
    later ? teamRelayEnvironment.pingDocument(environmentId, "later") : off,
  );
  const [target, setTarget] = useState<SavedMessagingItem | null>(null);
  const change = (entry: SavedMessagingItem, at?: number) => {
    const id = entry.messageId;
    const existing = entries?.[id];
    const value = existing?.value ?? savedItem(entry);
    void save({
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
  return {
    later,
    entries,
    synced: entries ? savedMessages(entries) : [],
    toggle: (entry: SavedMessagingItem) => change(entry),
    remind: later ? setTarget : undefined,
    dialog:
      target && later ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Remind me`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <p dir="auto" className="line-clamp-2 text-sm">
                {target.excerpt}
              </p>
              <PingTimePicker
                label={gt`Set reminder`}
                choose={(at) => {
                  change(target, at);
                  setTarget(null);
                }}
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null,
  };
}

/** One device import. Keep tombstones out even when talking to a server predating import. */
export function usePingLaterSync({
  environmentId,
  scope,
  me,
  activity,
  local,
}: {
  environmentId: EnvironmentId;
  scope: string;
  me: string;
  activity: PingActivity;
  local: readonly SavedMessagingItem[];
}) {
  const gt = useGT();
  const { save, later, drafts } = usePingActions(environmentId);
  const items = useAtomValue(
    later ? teamRelayEnvironment.pingDocument(environmentId, "later") : off,
  );
  const [savedDone, setSavedDone] = useLocalStorage(
    "ping-import-saved:" + scope,
    false,
    Schema.Boolean,
  );
  const [draftsDone, setDraftsDone] = useLocalStorage(
    "ping-import-drafts:" + scope,
    false,
    Schema.Boolean,
  );
  const writing = useAtomValue(
    drafts && !draftsDone ? teamRelayEnvironment.pingDocument(environmentId, "drafts") : off,
  );
  const sync = useAtomValue(
    later || (drafts && !draftsDone) ? teamRelayEnvironment.pingSyncStatus(environmentId) : off,
  );
  const importing = useRef(new Set<string>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Copy local-only entries once the server has supplied this person's snapshot.
  useEffect(() => {
    if (!sync || sync === "offline") return;
    const copy = async (input: PingStateUpdate, done: (value: boolean) => void) => {
      const key = scope + ":" + input.doc;
      if (importing.current.has(key)) return;
      importing.current.add(key);
      const batch: PingStateUpdate = { ...input, import: true };
      if (!input.changes.length || (await save(batch))) done(true);
      else importing.current.delete(key);
    };
    if (items && !savedDone)
      void copy(
        {
          doc: "later",
          changes: local.flatMap((entry) =>
            Object.hasOwn(items, entry.messageId)
              ? []
              : [{ id: entry.messageId, value: savedItem(entry), expectedUpdatedAt: null }],
          ),
        },
        setSavedDone,
      );
    if (writing && !draftsDone)
      void copy(
        {
          doc: "drafts",
          changes: Array.from(activity.drafts.entries()).flatMap(([key, draft]) => {
            const id = wireDraftId(key);
            return key.startsWith("g:") && !Object.hasOwn(writing, id)
              ? [{ id, value: toWireDraft(draft, Date.now()), expectedUpdatedAt: null }]
              : [];
          }),
        },
        setDraftsDone,
      );
  }, [
    scope,
    items,
    writing,
    sync,
    savedDone,
    draftsDone,
    activity,
    local,
    save,
    setSavedDone,
    setDraftsDone,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The sending server marks delivery on its own key. Recover a missed change from the next snapshot.
  useEffect(() => {
    if (!items) return;
    for (const { id, value } of Object.values(items)) {
      if (
        value?.state !== "in_progress" ||
        value.notifiedBy !== me ||
        value.remindAt === undefined ||
        value.conversationKey?.startsWith("c:")
      )
        continue;
      const key = "ping-delivered:" + scope + ":" + id;
      if (readLocalStorageValue(key, -1, Schema.Number) === value.remindAt) continue;
      toastManager.add({
        type: "info",
        title: gt`Ping reminder`,
        description: value.text || gt`Open Later to see your saved message.`,
      });
      writeLocalStorageValue(key, value.remindAt, -1, Schema.Number);
    }
  }, [items, scope, me, gt]);
}
