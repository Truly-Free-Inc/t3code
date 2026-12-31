import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from "electron";

/** Pop-outs with this name prefix are a huddle's pop-out window. */
const HUDDLE_WINDOW_PREFIX = "t3-huddle:";
/** Pop-outs with this name prefix show a remote participant's shared screen. */
const HUDDLE_SCREEN_WINDOW_PREFIX = "t3-huddle-screen:";
const HUDDLE_WINDOW_SIZE = { width: 420, height: 480 } as const;
const HUDDLE_WINDOW_MARGIN_PX = 24;

export const isHuddleWindow = (name: string) => name.startsWith(HUDDLE_WINDOW_PREFIX);
export const isHuddleScreenWindow = (name: string) => name.startsWith(HUDDLE_SCREEN_WINDOW_PREFIX);

const huddleWindows = new WeakSet<BrowserWindow>();
/** The app draws the title bar of every other window. */
export const hasSystemTitleBar = (window: BrowserWindow) => huddleWindows.has(window);

/** Compact pop-out in the corner with a system title bar, resizable and fullscreenable. */
export const huddleWindowOptions = (workArea: Rectangle): BrowserWindowConstructorOptions => ({
  ...HUDDLE_WINDOW_SIZE,
  x: workArea.x + workArea.width - HUDDLE_WINDOW_SIZE.width - HUDDLE_WINDOW_MARGIN_PX,
  y: workArea.y + workArea.height - HUDDLE_WINDOW_SIZE.height - HUDDLE_WINDOW_MARGIN_PX,
  minWidth: 280,
  minHeight: 220,
  titleBarStyle: "default",
  fullscreenable: true,
  maximizable: true,
});

/** Separate screenshare viewer window that opens directly into fullscreen. */
export const huddleScreenWindowOptions = (
  workArea: Rectangle,
): BrowserWindowConstructorOptions => ({
  ...workArea,
  minWidth: 640,
  minHeight: 360,
  titleBarStyle: "default",
  backgroundColor: "#000000",
  fullscreenable: true,
  maximizable: true,
  fullscreen: true,
});

/**
 * Keeps the mini huddle window floating above other apps while windowed, and drops always-on-top
 * while fullscreen so macOS/Windows native fullscreen spaces work cleanly.
 */
export function keepHuddleWindowOnTop(window: BrowserWindow): void {
  huddleWindows.add(window);
  window.setAlwaysOnTop(true, "floating");
  window.on("enter-full-screen", () => {
    if (!window.isDestroyed()) window.setAlwaysOnTop(false);
  });
  window.on("leave-full-screen", () => {
    if (!window.isDestroyed()) window.setAlwaysOnTop(true, "floating");
  });
}

/** Adopts a screenshare viewer window and ensures it enters fullscreen cleanly. */
export function adoptHuddleScreenWindow(window: BrowserWindow): void {
  huddleWindows.add(window);
  if (!window.isFullScreen()) {
    window.setFullScreen(true);
  }
}
