import { create } from "zustand";

/** Keep in step with the `--hub-rail-width` class on the app shell. */
export const HUB_RAIL_WIDTH = 72;

interface HubRailSlotState {
  readonly slot: HTMLElement | null;
  readonly setSlot: (slot: HTMLElement | null) => void;
}

/** The rail's section list. The sidebar owns the thread data its badges need, so it renders into it. */
export const useHubRailSlot = create<HubRailSlotState>()((set) => ({
  slot: null,
  setSlot: (slot) => set({ slot }),
}));
