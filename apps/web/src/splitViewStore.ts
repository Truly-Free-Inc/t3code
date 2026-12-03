import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/** Threads shown beside the routed one; with it, four columns at most. */
export const MAX_SPLIT_PANES = 3;
/** The narrowest a column may be dragged, as a share of the row. */
export const MIN_PANE_RATIO = 0.15;

interface SplitViewState {
  /** Scoped thread keys of the panes beside the routed thread, left to right. */
  readonly paneKeys: ReadonlyArray<string>;
  /** Column shares for the routed thread followed by each pane; empty means even. */
  readonly ratios: ReadonlyArray<number>;
  readonly openPane: (ref: ScopedThreadRef) => void;
  readonly closePane: (ref: ScopedThreadRef) => void;
  readonly replacePane: (from: ScopedThreadRef, to: ScopedThreadRef) => void;
  readonly setRatios: (ratios: ReadonlyArray<number>) => void;
}

/** Adds `key` as the rightmost pane; when full, it takes the rightmost pane's place. */
function withPaneOpened(paneKeys: ReadonlyArray<string>, key: string): ReadonlyArray<string> {
  if (paneKeys.includes(key)) return paneKeys;
  const kept =
    paneKeys.length >= MAX_SPLIT_PANES ? paneKeys.slice(0, MAX_SPLIT_PANES - 1) : paneKeys;
  return [...kept, key];
}

/** Even shares when the stored ones do not fit `count` columns, else the stored ones summing to 1. */
export function normalizeRatios(ratios: ReadonlyArray<number>, count: number): number[] {
  const usable =
    ratios.length === count && ratios.every((ratio) => Number.isFinite(ratio) && ratio > 0);
  if (!usable) return Array.from({ length: count }, () => 1 / count);
  const total = ratios.reduce((sum, ratio) => sum + ratio, 0);
  return ratios.map((ratio) => ratio / total);
}

/**
 * Moves the divider right of column `leftIndex` by `delta` (a share of the row), taking only
 * from the two columns beside it and keeping both at least `MIN_PANE_RATIO`.
 */
export function resizeRatios(
  ratios: ReadonlyArray<number>,
  leftIndex: number,
  delta: number,
): number[] {
  const next = [...ratios];
  const left = next[leftIndex];
  const right = next[leftIndex + 1];
  if (left === undefined || right === undefined) return next;
  const pair = left + right;
  const min = Math.min(MIN_PANE_RATIO, pair / 2);
  const nextLeft = Math.min(Math.max(left + delta, min), pair - min);
  next[leftIndex] = nextLeft;
  next[leftIndex + 1] = pair - nextLeft;
  return next;
}

/** The pane refs to show: stored ones, minus the routed thread, since a thread mounts once. */
export function visiblePaneRefs(
  paneKeys: ReadonlyArray<string>,
  primaryKey: string | null,
): ScopedThreadRef[] {
  const refs: ScopedThreadRef[] = [];
  for (const key of paneKeys) {
    if (key === primaryKey) continue;
    const ref = parseScopedThreadKey(key);
    if (ref !== null) refs.push(ref);
  }
  return refs;
}

export const useSplitViewStore = create<SplitViewState>()(
  persist(
    (set) => ({
      paneKeys: [],
      ratios: [],
      openPane: (ref) =>
        set((state) => {
          const paneKeys = withPaneOpened(state.paneKeys, scopedThreadKey(ref));
          // A new column count starts even rather than squeezing one column.
          return paneKeys === state.paneKeys
            ? state
            : { paneKeys, ratios: paneKeys.length === state.paneKeys.length ? state.ratios : [] };
        }),
      closePane: (ref) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          if (!state.paneKeys.includes(key)) return state;
          return { paneKeys: state.paneKeys.filter((paneKey) => paneKey !== key), ratios: [] };
        }),
      replacePane: (from, to) =>
        set((state) => {
          const fromKey = scopedThreadKey(from);
          const toKey = scopedThreadKey(to);
          if (!state.paneKeys.includes(fromKey)) return state;
          return {
            paneKeys: state.paneKeys
              .filter((key) => key !== toKey)
              .map((key) => (key === fromKey ? toKey : key)),
          };
        }),
      setRatios: (ratios) => set({ ratios }),
    }),
    {
      name: "t3code:split-view:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ paneKeys: state.paneKeys, ratios: state.ratios }),
    },
  ),
);

/** The width under which panes are hidden, matching the `lg` breakpoint the row uses. */
const SPLIT_VIEW_MIN_WIDTH_QUERY = "(min-width: 1024px)";

/** Side chats and subagents open beside their parent already, as its right panel's tabs. */
export function isSplitPaneThread(thread: {
  readonly lineage: {
    readonly sideChat?: boolean | undefined;
    readonly relationshipToParent: string | null;
  };
}): boolean {
  return thread.lineage.sideChat !== true && thread.lineage.relationshipToParent !== "subagent";
}

/**
 * Whether a menu should offer opening `ref` beside the main view: there is a main view on a wide
 * enough window, `thread` is a top-level thread, and it is not already on screen.
 */
export function canOpenThreadInSplit(
  ref: ScopedThreadRef,
  thread: Parameters<typeof isSplitPaneThread>[0] | null | undefined,
  mainView: { readonly threadKey: string | null } | null,
): boolean {
  if (mainView === null || !thread || !isSplitPaneThread(thread)) return false;
  if (typeof window === "undefined" || !window.matchMedia(SPLIT_VIEW_MIN_WIDTH_QUERY).matches) {
    return false;
  }
  const key = scopedThreadKey(ref);
  return key !== mainView.threadKey && !useSplitViewStore.getState().paneKeys.includes(key);
}

/** The narrowest a pane may be before it hides; below this a chat wraps a word per line. */
const MIN_PANE_WIDTH_PX = 340;
/** What the main view keeps for itself, more while its right panel shares its column. */
const MIN_PRIMARY_WIDTH_PX = 420;
const MIN_PRIMARY_WITH_PANEL_WIDTH_PX = 820;

/**
 * How many of `count` panes fit beside the main view in a row `rowWidth` wide. The rest stay
 * stored and come back when the row widens or the main view's right panel closes.
 */
export function fittingPaneCount(
  rowWidth: number | null,
  primaryPanelOpen: boolean,
  count: number,
): number {
  if (rowWidth === null) return count;
  const primaryMin = primaryPanelOpen ? MIN_PRIMARY_WITH_PANEL_WIDTH_PX : MIN_PRIMARY_WIDTH_PX;
  return Math.max(0, Math.min(count, Math.floor((rowWidth - primaryMin) / MIN_PANE_WIDTH_PX)));
}
