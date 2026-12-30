/* oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Shared client keystroke callbacks run outside an Effect runtime. */
import type { PingDraft as WireDraft, PingStateChange } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { PingDraft } from "./pingSidebar.ts";

export const wireDraftId = (key: string) => key.replace("/", ":");
export const draftDestination = (id: string) => {
  const [kind, group, rootId] = id.split(":");
  return { key: kind + ":" + group, ...(rootId ? { rootId } : {}) };
};

export function toWireDraft(draft: PingDraft, updatedAt: number): WireDraft {
  const { picked, ...rest } = draft;
  return { ...rest, mentions: picked.map((person) => person.pubkey), updatedAt };
}

export function restoreDraft(
  { mentions, updatedAt: _, ...rest }: WireDraft,
  overview: Pick<TeamRelayChatOverview, "people">,
): PingDraft {
  return { ...rest, picked: overview.people.filter((person) => mentions?.includes(person.pubkey)) };
}

type Change = PingStateChange<"drafts">;
/** One trailing batch across every conversation and thread in the session. A remount before
 * the server responds must see local typing, including the deletion after a send. */
export function createDraftQueue() {
  const pending = new Map<string, Change>();
  const writing = new Map<string, Change>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  return {
    get: (id: string) => pending.get(id) ?? writing.get(id),
    put(change: Change, save: (changes: Change[]) => Promise<boolean>) {
      pending.set(change.id, change);
      if (timer !== undefined) return;
      timer = setTimeout(
        async () => {
          timer = undefined;
          last = Date.now();
          const changes = Array.from(pending.values());
          pending.clear();
          for (const entry of changes) writing.set(entry.id, entry);
          const ok = await save(changes);
          for (const entry of changes) {
            if (writing.get(entry.id) !== entry) continue;
            writing.delete(entry.id);
            if (!ok && !pending.has(entry.id)) pending.set(entry.id, entry);
          }
        },
        Math.max(0, last + 1000 - Date.now()),
      );
    },
  };
}
