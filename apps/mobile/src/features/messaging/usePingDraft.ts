import { phoneDraftValue } from "@t3tools/client-runtime/state/ping-mobile-messages";
import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  restoreDraft,
  toWireDraft,
  wireDraftId,
  type DraftVersion,
  type SaveDrafts,
} from "@t3tools/client-runtime/state/ping-drafts";
import {
  pingGroupMentionFields,
  pingGroupMentionsIn,
  type PingGroupTarget,
} from "@t3tools/client-runtime/state/ping-mentions";
import { type PingActivity, type PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isTeamRelayError } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingDraft as WireDraft } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";

import { useGT } from "gt-react-native";
import { useRef, useState, useSyncExternalStore } from "react";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentScopeDenied } from "../../state/session";
import { teamRelayEnvironment as relay, usePingFeatures } from "./messagingState";
import { noDocument, phoneConflicts } from "./usePingMessages";

// A retry must use the account that typed this draft, even after a sign-in change.
export function useDraftWriter(environmentId: EnvironmentId, me: string) {
  const update = useAtomCommand(relay.updatePingState, { reportFailure: false });
  const save: SaveDrafts = async (changes) => {
    const result = await update({ environmentId, input: { doc: "drafts", changes, me } });
    if (result._tag === "Success") return result.value.entries;
    const error = squashAtomCommandFailure(result);
    return isTeamRelayError(error) && (error.reason === "too-large" || error.reason === "conflict")
      ? error.reason
      : false;
  };
  return save;
}

const idle = () => () => {};

export function usePingDraft(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview,
  activity: PingActivity,
  key: string,
  edit: string | undefined,
  groups: readonly PingGroupTarget[],
) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const denied = useEnvironmentScopeDenied(environmentId, "settings:write");
  const sync = edit === undefined && key.startsWith("g:") && on("drafts") && !denied;
  const id = wireDraftId(key);
  const queue = sync ? activity.drafts.queue : null;
  const save = useDraftWriter(environmentId, overview.me);
  const remote = useAtomValue(
    sync ? relay.pingDocument(environmentId, "drafts") : noDocument,
    (entries) => (entries === null ? undefined : (entries[id] ?? null)),
  );
  const queued = useSyncExternalStore(queue?.subscribe ?? idle, () => queue?.get(id));
  const [held, setHeld] = useAtom(phoneConflicts(activity.drafts.scope));
  const conflict = sync ? held.get(id) : null;
  const keep = (value: WireDraft | null) =>
    setHeld((before) => {
      const next = new Map(before);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  const blank: PingDraft = { text: edit ?? "", picked: [], attachments: [] };
  const [local, setLocal] = useState<{ sync: boolean; value: PingDraft } | null>(null);
  const typed = useRef<{ sync: boolean; value: PingDraft; version: DraftVersion } | null>(null);
  const wire = conflict ?? (queued ? queued.value : phoneDraftValue(remote));
  const current =
    local?.sync === sync
      ? local.value
      : edit !== undefined
        ? blank
        : sync && wire !== undefined
          ? wire
            ? restoreDraft(wire, overview)
            : blank
          : (activity.drafts.get(key) ?? blank);
  const persist = (next: PingDraft, version: DraftVersion) => {
    const { groupMention } = pingGroupMentionFields(
      pingGroupMentionsIn(next.text, groups, next.picked),
    );
    const { groupMention: _, ...rest } = next;
    const value =
      !next.text && !next.attachments.length
        ? null
        : toWireDraft({ ...rest, ...(groupMention ? { groupMention } : {}) }, Date.now());
    if (version.conflict || version.onSynced) keep(value);
    if (version.conflict) return;
    queue?.put({ id, value, expectedUpdatedAt: version.stamp }, save, version, (reason) => {
      if (reason === "conflict") keep(value);
      Dialog.alert(
        reason === "conflict"
          ? gt`This draft changed elsewhere. Choose which version to keep.`
          : gt`This draft is too large to sync. Shorten it to resume syncing.`,
      );
    });
  };
  const change = (
    update: Partial<PingDraft> | ((draft: PingDraft) => Partial<PingDraft>),
    clear = false,
    clearReply = false,
  ) => {
    const previous = typed.current?.sync === sync ? typed.current : null;
    const latest = previous?.value ?? current;
    const patch = typeof update === "function" ? update(latest) : update;
    const value = clear ? blank : { ...latest, ...patch };
    if (clearReply) delete value.replyTo;
    const version = previous?.version ??
      queue?.version(id) ?? {
        stamp: remote?.value ? remote.updatedAt : null,
        conflict: !!conflict,
      };
    typed.current = clear ? null : { sync, value, version };
    setLocal(typed.current);
    if (edit !== undefined) return;
    if (!sync) {
      if (clear || patch.text !== undefined) activity.setText(key, value.text);
      return;
    }
    // Until a snapshot arrives, a null base makes the host reject an overwrite of an unseen draft.
    if (clear && remote === undefined && !previous && !queued) return;
    persist(value, version);
  };
  const resolve = (mine: boolean) => {
    if (!sync || remote === undefined) return;
    if (!mine) {
      queue?.discard(id);
      keep(null);
      typed.current = null;
      setLocal(null);
      return;
    }
    const version = { stamp: remote?.value ? remote.updatedAt : null, onSynced: () => keep(null) };
    typed.current = { sync, value: current, version };
    setLocal(typed.current);
    persist(current, version);
  };
  return { current, change, resolve: conflict ? resolve : null };
}
