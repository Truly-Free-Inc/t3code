import { createContext } from "react";

/**
 * True for the routed thread while split panes sit to its right. Its window-corner controls
 * then pin to its own column instead of the window, where they would cover the rightmost pane.
 */
export const SplitViewActiveContext = createContext(false);
