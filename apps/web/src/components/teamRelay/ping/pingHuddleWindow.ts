/** The huddle's pop-out window. It is a view of this page's huddle, which goes on without it. */
import { create } from "zustand";

import { trackPenPresses } from "~/lib/pressPointer";
import {
  createPopoutContainer,
  makeNodesWithThisDocument,
  mirrorDocumentStyles,
  stylesLoaded,
} from "~/threadPopoutStore";
import { huddleCall } from "./pingHuddleClient";

interface HuddleWindow {
  /** Null where it is a browser's picture-in-picture window. */
  readonly name: string | null;
  readonly window: Window;
  readonly content: HTMLElement;
  readonly popups: HTMLElement;
}

interface DocumentPictureInPicture {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

export const useHuddleWindow = create<{
  readonly open: HuddleWindow | null;
  readonly isFullscreen: boolean;
}>(() => ({
  open: null,
  isFullscreen: false,
}));

const pictureInPicture = (): DocumentPictureInPicture | undefined =>
  (window as Window & { documentPictureInPicture?: DocumentPictureInPicture })
    .documentPictureInPicture;

export const canOpenHuddleWindow = () =>
  window.desktopBridge !== undefined || pictureInPicture() !== undefined;

let opened = 0;
let isOpening = false;

async function createWindow(): Promise<Pick<HuddleWindow, "name" | "window"> | null> {
  const desktop = window.desktopBridge;
  if (!desktop) {
    const child = await pictureInPicture()?.requestWindow({ width: 420, height: 480 });
    return child ? { name: null, window: child } : null;
  }
  // A name that was used before could find the window that is just closing.
  const name = `t3-huddle:${(opened += 1)}`;
  await desktop.allowThreadPopout(name);
  const child = window.open("about:blank", name, "popup");
  return child && { name, window: child };
}

/** False when the window couldn't be made. */
export async function openHuddleWindow(): Promise<boolean> {
  if (isOpening || useHuddleWindow.getState().open) return true;
  isOpening = true;
  const created = await createWindow().catch(() => null);
  if (!created) {
    isOpening = false;
    return false;
  }
  const { document: child } = created.window;
  makeNodesWithThisDocument(child);
  trackPenPresses(child);
  const stopMirroringStyles = mirrorDocumentStyles(child);

  const unsubscribeDesktopFullscreen =
    created.name && typeof window.desktopBridge?.onWindowFullscreenStateChange === "function"
      ? window.desktopBridge.onWindowFullscreenStateChange((fullscreen) => {
          useHuddleWindow.setState((state) =>
            state.open?.window === created.window ? { isFullscreen: fullscreen } : state,
          );
        }, created.name)
      : undefined;

  const onDomFullscreenChange = () => {
    const isFs = child.fullscreenElement !== null;
    useHuddleWindow.setState((state) =>
      state.open?.window === created.window ? { isFullscreen: isFs } : state,
    );
  };
  child.addEventListener("fullscreenchange", onDomFullscreenChange);

  created.window.addEventListener("pagehide", () => {
    isOpening = false;
    stopMirroringStyles();
    unsubscribeDesktopFullscreen?.();
    child.removeEventListener("fullscreenchange", onDomFullscreenChange);
    useHuddleWindow.setState((state) =>
      state.open?.window === created.window ? { open: null, isFullscreen: false } : state,
    );
  });
  await stylesLoaded(child);
  isOpening = false;
  if (created.window.closed || !huddleCall.getState().call) {
    created.window.close();
    return true;
  }
  useHuddleWindow.setState({
    open: {
      ...created,
      content: createPopoutContainer(child),
      popups: createPopoutContainer(child),
    },
    isFullscreen: false,
  });
  return true;
}

export function setHuddleWindowFullscreen(fullscreen: boolean): void {
  const { open } = useHuddleWindow.getState();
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

export function closeHuddleWindow(): void {
  useHuddleWindow.getState().open?.window.close();
}

huddleCall.subscribe(() => {
  if (!huddleCall.getState().call) closeHuddleWindow();
});

/** Shows the app's main window, for what the small one has no room for. */
export function revealMainWindow(): void {
  window.focus();
  void window.desktopBridge?.revealWindow().catch(() => undefined);
}
