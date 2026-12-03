import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  MAX_SPLIT_PANES,
  MIN_PANE_RATIO,
  fittingPaneCount,
  isSplitPaneThread,
  normalizeRatios,
  resizeRatios,
  useSplitViewStore,
  visiblePaneRefs,
} from "./splitViewStore";

const ref = (threadId: string, environmentId = "env") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});

describe("splitViewStore", () => {
  beforeEach(() => {
    useSplitViewStore.setState({ paneKeys: [], ratios: [] });
  });

  it("opens a thread once", () => {
    const { openPane } = useSplitViewStore.getState();
    openPane(ref("a"));
    openPane(ref("a"));
    expect(useSplitViewStore.getState().paneKeys).toEqual([scopedThreadKey(ref("a"))]);
  });

  it("replaces the rightmost pane when full", () => {
    const { openPane } = useSplitViewStore.getState();
    for (let index = 0; index < MAX_SPLIT_PANES; index += 1) openPane(ref(`t${index}`));
    openPane(ref("extra"));
    const { paneKeys } = useSplitViewStore.getState();
    expect(paneKeys).toHaveLength(MAX_SPLIT_PANES);
    expect(paneKeys.at(-1)).toBe(scopedThreadKey(ref("extra")));
    expect(paneKeys[0]).toBe(scopedThreadKey(ref("t0")));
  });

  it("keeps threads with the same id in different environments apart", () => {
    const { openPane } = useSplitViewStore.getState();
    openPane(ref("a", "one"));
    openPane(ref("a", "two"));
    expect(useSplitViewStore.getState().paneKeys).toHaveLength(2);
  });

  it("resets column shares when the column count changes", () => {
    const { openPane, setRatios, closePane } = useSplitViewStore.getState();
    openPane(ref("a"));
    setRatios([0.7, 0.3]);
    openPane(ref("b"));
    expect(useSplitViewStore.getState().ratios).toEqual([]);
    setRatios([0.5, 0.3, 0.2]);
    closePane(ref("a"));
    expect(useSplitViewStore.getState().ratios).toEqual([]);
  });

  it("swaps a pane for the thread that left the main view, in place", () => {
    const { openPane, replacePane } = useSplitViewStore.getState();
    openPane(ref("a"));
    openPane(ref("b"));
    replacePane(ref("a"), ref("main"));
    expect(useSplitViewStore.getState().paneKeys).toEqual([
      scopedThreadKey(ref("main")),
      scopedThreadKey(ref("b")),
    ]);
  });

  it("does not duplicate a pane when the swapped-in thread is already open", () => {
    const { openPane, replacePane } = useSplitViewStore.getState();
    openPane(ref("a"));
    openPane(ref("b"));
    replacePane(ref("a"), ref("b"));
    expect(useSplitViewStore.getState().paneKeys).toEqual([scopedThreadKey(ref("b"))]);
  });
});

describe("visiblePaneRefs", () => {
  it("round-trips thread ids that contain colons", () => {
    const imported = ref("imported:agent:thread-1");
    expect(visiblePaneRefs([scopedThreadKey(imported)], null)).toEqual([imported]);
  });

  it("leaves out the routed thread and unparseable keys", () => {
    const keys = [scopedThreadKey(ref("a")), "garbage", scopedThreadKey(ref("b"))];
    expect(visiblePaneRefs(keys, scopedThreadKey(ref("a")))).toEqual([ref("b")]);
  });
});

describe("normalizeRatios", () => {
  it("falls back to even shares when the count does not match", () => {
    expect(normalizeRatios([0.7, 0.3], 3)).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it("scales stored shares to sum to one", () => {
    expect(normalizeRatios([2, 2], 2)).toEqual([0.5, 0.5]);
  });

  it("rejects non-positive shares", () => {
    expect(normalizeRatios([1, 0], 2)).toEqual([0.5, 0.5]);
  });
});

describe("resizeRatios", () => {
  it("moves share between the two columns beside the divider only", () => {
    const next = resizeRatios([0.4, 0.3, 0.3], 0, 0.1);
    expect(next[0]).toBeCloseTo(0.5);
    expect(next[1]).toBeCloseTo(0.2);
    expect(next[2]).toBeCloseTo(0.3);
  });

  it("stops at the minimum width", () => {
    const next = resizeRatios([0.5, 0.5], 0, 0.9);
    expect(next[1]).toBeCloseTo(MIN_PANE_RATIO);
    expect(next[0]).toBeCloseTo(1 - MIN_PANE_RATIO);
  });

  it("ignores a divider that does not exist", () => {
    expect(resizeRatios([0.5, 0.5], 1, 0.1)).toEqual([0.5, 0.5]);
  });
});

describe("isSplitPaneThread", () => {
  it("keeps side chats and subagents out of panes", () => {
    expect(isSplitPaneThread({ lineage: { relationshipToParent: null } })).toBe(true);
    expect(isSplitPaneThread({ lineage: { relationshipToParent: "fork" } })).toBe(true);
    expect(isSplitPaneThread({ lineage: { relationshipToParent: "subagent" } })).toBe(false);
    expect(isSplitPaneThread({ lineage: { relationshipToParent: null, sideChat: true } })).toBe(
      false,
    );
  });
});

describe("fittingPaneCount", () => {
  it("shows every pane before the row is measured", () => {
    expect(fittingPaneCount(null, false, 3)).toBe(3);
  });

  it("hides panes that would be too narrow", () => {
    expect(fittingPaneCount(1660, false, 3)).toBe(3);
    expect(fittingPaneCount(1100, false, 3)).toBe(2);
    expect(fittingPaneCount(700, false, 3)).toBe(0);
  });

  it("leaves the main view more room while its right panel is open", () => {
    expect(fittingPaneCount(1184, true, 2)).toBe(1);
    expect(fittingPaneCount(844, true, 3)).toBe(0);
  });
});
