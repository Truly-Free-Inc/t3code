/* oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Shared client keystroke callbacks run outside an Effect runtime. */
import type {
  PingDraft as WireDraft,
  PingStateChange,
  PingStateEntries,
} from "@t3tools/contracts/pingState";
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
export interface DraftVersion {
  stamp: number | null;
  conflict?: boolean;
  previousDraft?: WireDraft | null;
  onSynced?: () => void;
}

export type SaveDrafts = (
  changes: Change[],
) => Promise<readonly { id: string; updatedAt: number }[] | "conflict" | "too-large" | false>;
interface Write {
  change: Change;
  version: DraftVersion;
  save: SaveDrafts;
  single?: boolean;
  warn?: ((reason: "too-large" | "conflict") => void) | undefined;
}

/** The saved drafts with what this client still has to save on top, newest first. */
export function currentDrafts(
  saved: PingStateEntries<"drafts">,
  unsaved: readonly Change[],
): { id: string; value: WireDraft }[] {
  const drafts = new Map(Object.values(saved).map((entry) => [entry.id, entry]));
  for (const { id, value } of unsaved)
    drafts.set(id, { id, value, updatedAt: value?.updatedAt ?? 0 });
  return Array.from(drafts.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap(({ id, value }) => (value ? [{ id, value }] : []));
}

/** One serial queue for the whole session. Only acknowledgements of this editor's own writes
 * advance its base version. A concurrent edit elsewhere can never become its new base. */
export function createDraftQueue() {
  const pending = new Map<string, Write>();
  const local = new Map<string, Write>();
  const oversized = new Set<string>();
  const listeners = new Set<() => void>();
  let unsaved: readonly Change[] | null = null;
  const notify = () => {
    unsaved = null;
    for (const listener of listeners) listener();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let last = -Infinity;
  let retry = 0;
  const schedule = () => {
    if (timer !== undefined || busy || !pending.size) return;
    timer = setTimeout(flush, Math.max(0, last + Math.max(1000, retry) - Date.now()));
  };
  const flush = async () => {
    timer = undefined;
    busy = true;
    last = Date.now();
    const all = Array.from(pending.values());
    const batch = all[0]?.single ? all.slice(0, 1) : all.filter((row) => !row.single);
    const first = batch[0]!;
    for (const { change } of batch) pending.delete(change.id);
    const result = await first.save(
      batch.map(({ change, version }) => ({
        ...change,
        expectedUpdatedAt: version.stamp,
        ...(version.previousDraft !== undefined ? { previousDraft: version.previousDraft } : {}),
      })),
    );
    retry = result === false ? Math.min(60000, Math.max(1000, retry * 2)) : 0;
    for (const row of batch) {
      const {
        change: { id, value },
        version,
      } = row;
      if (result === false || result === "conflict" || result === "too-large") {
        if (result === false) version.previousDraft = value;
        if (version.conflict) continue;
        if (batch.length > 1 || result === false) {
          if (!pending.has(id)) pending.set(id, { ...row, single: true });
          continue;
        }
        if (result === "too-large") {
          if (!oversized.has(id)) {
            oversized.add(id);
            row.warn?.("too-large");
          }
          continue;
        }
        version.conflict = true;
        const latest = local.get(id);
        if (latest?.version === version && latest.change.value) latest.warn?.("conflict");
        if (pending.get(id)?.version === version) pending.delete(id);
        if (local.get(id)?.version === version) local.delete(id);
      } else {
        delete version.previousDraft;
        oversized.delete(id);
        const stamp = result.find((entry) => entry.id === id);
        if (stamp) version.stamp = value ? stamp.updatedAt : null;
        if (local.get(id)?.change === row.change) {
          local.delete(id);
          version.onSynced?.();
          delete version.onSynced;
        }
      }
    }
    busy = false;
    notify();
    schedule();
  };
  const retryNow = () => {
    if (retry && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      retry = 0;
    }
    schedule();
  };
  return {
    retryNow,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (id: string) => local.get(id)?.change,
    /** What isn't saved yet; the same array until a listener is told. */
    changes: () => (unsaved ??= Array.from(local.values(), ({ change }) => change)),
    version: (id: string) => local.get(id)?.version,
    /** Stop saving a draft its writer gave up. A save already on its way can still arrive. */
    discard(id: string) {
      const row = local.get(id);
      if (!row) return;
      row.version.conflict = true;
      pending.delete(id);
      local.delete(id);
      oversized.delete(id);
      if (!pending.size) {
        clearTimeout(timer);
        timer = undefined;
        retry = 0;
      }
      notify();
    },
    put(
      change: Change,
      save: SaveDrafts,
      version: DraftVersion = { stamp: change.expectedUpdatedAt ?? null },
      warn?: Write["warn"],
    ) {
      if (version.conflict) return;
      const row = { change, save, version, warn };
      pending.set(change.id, row);
      local.set(change.id, row);
      notify();
      retryNow();
    },
  };
}
