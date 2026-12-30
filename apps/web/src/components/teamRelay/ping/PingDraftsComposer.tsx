import { useAtomValue } from "@effect/atom-react";
import { restoreDraft, toWireDraft, wireDraftId } from "@t3tools/client-runtime/state/ping-drafts";
import {
  pingGroupMentionFields,
  pingGroupMentionsIn,
  type PingGroupTarget,
} from "@t3tools/client-runtime/state/ping-mentions";
import type { PingActivity, PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { useState, useRef } from "react";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { usePingActions } from "./PingSchedule";

export type RelayDrafts = PingActivity["drafts"] | Map<string, PingDraft>;

const off = Atom.make(null);

export function useComposerDraft(
  environmentId: EnvironmentId,
  overview: TeamRelayChatOverview,
  drafts: RelayDrafts,
  key: string | null,
  initialDraft: string,
  groups: readonly PingGroupTarget[],
) {
  const actions = usePingActions(environmentId);
  const sync = "queue" in drafts && actions.drafts && key?.startsWith("g:") === true;
  const id = wireDraftId(key ?? "");
  const remote = useAtomValue(
    sync ? teamRelayEnvironment.pingEntry(environmentId, "drafts", id) : off,
  );
  const blank: PingDraft = { text: initialDraft, attachments: [], picked: [] };
  // Until the first keystroke a live draft follows the server, even on a slow initial load.
  // Once edited, the local buffer owns the caret and text until the composer is left.
  const [editing, setEditing] = useState<{ sync: boolean; value: PingDraft } | null>(null);
  const queued = sync ? drafts.queue.get(id) : undefined;
  const wire = queued ? queued.value : remote?.value;
  const current =
    editing?.sync === sync
      ? editing.value
      : sync
        ? wire
          ? restoreDraft(wire, overview)
          : blank
        : (key && drafts.get(key)) || blank;

  const typed = useRef<typeof editing>(null);
  const latest = () => {
    if (typed.current?.sync === sync) return typed.current.value;
    if (!key) return current;
    if (!sync) return drafts.get(key) ?? current;
    const pending = drafts.queue.get(id);
    return pending ? (pending.value ? restoreDraft(pending.value, overview) : blank) : current;
  };
  const changeDraft = (patch: Partial<PingDraft>) => {
    const next: PingDraft =
      patch.text === "" && patch.attachments?.length === 0
        ? { text: "", picked: [], attachments: [] }
        : { ...latest(), ...patch };
    typed.current = { sync, value: next };
    setEditing({ sync, value: next });
    if (!key) return;
    const empty = !next.text && !next.attachments.length;
    if (!sync) {
      if (empty) drafts.delete(key);
      else {
        const { alsoToChannel: _, ...local } = next;
        drafts.set(key, local);
      }
      return;
    }
    const { groupMention } = pingGroupMentionFields(
      pingGroupMentionsIn(next.text, groups, next.picked),
    );
    const { groupMention: _, ...rest } = next;
    const value = empty
      ? null
      : toWireDraft({ ...rest, ...(groupMention ? { groupMention } : {}) }, Date.now());
    drafts.queue.put({ id, value }, (changes) => actions.save({ doc: "drafts", changes }));
  };
  return { current, latest, changeDraft, actions };
}
