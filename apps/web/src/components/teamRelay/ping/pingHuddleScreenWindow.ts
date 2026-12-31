/**
 * Dedicated screenshare viewer window for Ping huddles.
 *
 * When a remote participant starts sharing their screen, this opens a separate window that enters
 * fullscreen automatically while letting the user easily exit fullscreen or jump back to their
 * huddle controls.
 */
import { create } from "zustand";

import { trackPenPresses } from "~/lib/pressPointer";
import {
  createPopoutContainer,
  makeNodesWithThisDocument,
  mirrorDocumentStyles,
  stylesLoaded,
} from "~/threadPopoutStore";
import { huddleCall } from "./pingHuddleClient";
import { revealMainWindow, useHuddleWindow } from "./pingHuddleWindow";

export interface HuddleScreenWindow {
  /** Frame name used by Electron IPC (`t3-huddle-screen:<n>`), or null on web. */
  readonly name: string | null;
  readonly window: Window;
  readonly content: HTMLElement;
  readonly popups: HTMLElement;
}

export const useHuddleScreenWindow = create<{
  readonly open: HuddleScreenWindow | null;
  readonly activeSessionId: string | null;
  readonly isFullscreen: boolean;
}>(() => ({ open: null, activeSessionId: null, isFullscreen: false }));

let opened = 0;
let isOpening = false;

async function createScreenWindow(): Promise<Pick<HuddleScreenWindow, "name" | "window"> | null> {
  const desktop = window.desktopBridge;
  const name = `t3-huddle-screen:${(opened += 1)}`;
  if (desktop) {
    await desktop.allowThreadPopout(name);
    const child = window.open("about:blank", name, "popup");
    return child ? { name, window: child } : null;
  }
  const child = window.open("about:blank", name, "popup,width=1280,height=800");
  return child ? { name: null, window: child } : null;
}

/**
 * Opens (or focuses & switches) the separate screenshare window for `sessionId` and requests
 * fullscreen automatically. Returns false if the browser blocked the popup.
 */
export async function openHuddleScreenWindow(sessionId: string): Promise<boolean> {
  const existing = useHuddleScreenWindow.getState().open;
  if (existing && !existing.window.closed) {
    useHuddleScreenWindow.setState({ activeSessionId: sessionId });
    if (existing.name) {
      void window.desktopBridge?.revealThreadPopout(existing.name).catch(() => undefined);
    } else {
      existing.window.focus();
    }
    return true;
  }
  if (isOpening) {
    useHuddleScreenWindow.setState({ activeSessionId: sessionId });
    return true;
  }
  isOpening = true;
  const created = await createScreenWindow().catch(() => null);
  if (!created) {
    isOpening = false;
    return false;
  }

  const { document: child } = created.window;
  makeNodesWithThisDocument(child);
  trackPenPresses(child);
  const stopMirroringStyles = mirrorDocumentStyles(child);

  let initialFullscreen = created.name !== null;
  const unsubscribeDesktopFullscreen =
    created.name && typeof window.desktopBridge?.onWindowFullscreenStateChange === "function"
      ? window.desktopBridge.onWindowFullscreenStateChange((fullscreen) => {
          initialFullscreen = fullscreen;
          useHuddleScreenWindow.setState((state) =>
            state.open?.window === created.window ? { isFullscreen: fullscreen } : state,
          );
        }, created.name)
      : undefined;

  const onDomFullscreenChange = () => {
    const isFs = child.fullscreenElement !== null;
    useHuddleScreenWindow.setState((state) =>
      state.open?.window === created.window ? { isFullscreen: isFs } : state,
    );
  };
  child.addEventListener("fullscreenchange", onDomFullscreenChange);

  created.window.addEventListener("pagehide", () => {
    isOpening = false;
    stopMirroringStyles();
    unsubscribeDesktopFullscreen?.();
    child.removeEventListener("fullscreenchange", onDomFullscreenChange);
    useHuddleScreenWindow.setState((state) =>
      state.open?.window === created.window
        ? { open: null, activeSessionId: null, isFullscreen: false }
        : state,
    );
  });

  await stylesLoaded(child);
  isOpening = false;
  if (created.window.closed || !huddleCall.getState().call) {
    created.window.close();
    return true;
  }

  useHuddleScreenWindow.setState({
    open: {
      ...created,
      content: createPopoutContainer(child),
      popups: createPopoutContainer(child),
    },
    activeSessionId: sessionId,
    isFullscreen: initialFullscreen,
  });

  // On desktop Electron, the window is created fullscreen via `huddleScreenWindowOptions`.
  // On web browsers, attempt DOM fullscreen (silently ignored if browser requires a user gesture).
  if (!created.name) {
    void child.documentElement
      .requestFullscreen?.()
      .then(() => {
        useHuddleScreenWindow.setState((state) =>
          state.open?.window === created.window ? { isFullscreen: true } : state,
        );
      })
      .catch(() => undefined);
  } else {
    void window.desktopBridge
      ?.setHuddleWindowFullscreen?.(created.name, true)
      .catch(() => undefined);
  }
  return true;
}

export function setHuddleScreenFullscreen(fullscreen: boolean): void {
  const { open } = useHuddleScreenWindow.getState();
  if (!open || open.window.closed) return;
  if (open.name && window.desktopBridge?.setHuddleWindowFullscreen) {
    void window.desktopBridge
      .setHuddleWindowFullscreen(open.name, fullscreen)
      .catch(() => undefined);
    return;
  }
  const doc = open.window.document;
  if (fullscreen) {
    void doc.documentElement.requestFullscreen?.().catch(() => undefined);
  } else if (doc.fullscreenElement) {
    void doc.exitFullscreen?.().catch(() => undefined);
  }
}

export function closeHuddleScreenWindow(): void {
  useHuddleScreenWindow.getState().open?.window.close();
}

/**
 * Switches focus from the screenshare window back to the user's huddle controls (pop-out mini
 * window if open, otherwise the main app window with the sidebar-docked huddle).
 */
export function focusHuddleControls(): void {
  const screen = useHuddleScreenWindow.getState().open;
  if (screen && !screen.name && screen.window.document.fullscreenElement) {
    void screen.window.document.exitFullscreen?.().catch(() => undefined);
  }
  const mini = useHuddleWindow.getState().open;
  if (mini && !mini.window.closed) {
    if (mini.name) {
      void window.desktopBridge?.revealThreadPopout(mini.name).catch(() => undefined);
    } else {
      mini.window.focus();
    }
    return;
  }
  revealMainWindow();
}

huddleCall.subscribe(() => {
  if (!huddleCall.getState().call) closeHuddleScreenWindow();
});
