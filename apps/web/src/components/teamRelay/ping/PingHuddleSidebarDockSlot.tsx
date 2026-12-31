import { create } from "zustand";

import { useSidebarVisibility } from "../../ui/sidebar";

/**
 * Holds the live DOM element inside the expanded sidebar where `PingHuddleHost` portals the
 * docked huddle panel above `SidebarChromeFooter`. Null while collapsed or unmounted.
 */
export const useHuddleSidebarDockSlot = create<{
  readonly slot: HTMLDivElement | null;
  readonly setSlot: (slot: HTMLDivElement | null) => void;
  readonly clearSlot: (slot: HTMLDivElement) => void;
}>((set) => ({
  slot: null,
  setSlot: (slot) => set({ slot }),
  clearSlot: (slot) => set((state) => (state.slot === slot ? { slot: null } : state)),
}));

/** In-flow flex slot above `SidebarChromeFooter`; collapses to 0px when no huddle is docked. */
export function PingHuddleSidebarDockSlot() {
  const isSidebarVisible = useSidebarVisibility();
  const setSlot = useHuddleSidebarDockSlot((state) => state.setSlot);
  const clearSlot = useHuddleSidebarDockSlot((state) => state.clearSlot);

  const attachRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    if (isSidebarVisible) {
      setSlot(node);
    } else {
      clearSlot(node);
    }
    return () => clearSlot(node);
  };

  return <div ref={attachRef} data-sidebar-zone="huddle" className="shrink-0 empty:hidden" />;
}
