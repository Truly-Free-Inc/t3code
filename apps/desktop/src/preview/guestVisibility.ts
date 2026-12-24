import type * as Electron from "electron";

// Electron's own message (lib/common/ipc-messages.ts). It has no public way to say this.
const VISIBILITY_CHANNEL = "GUEST_INSTANCE_VISIBILITY_CHANGE";

interface GuestInternals {
  _sendInternal?: (channel: string, ...args: ReadonlyArray<unknown>) => void;
}

interface GuestVisibility {
  shown: boolean;
  readonly tell: () => void;
}

const guests = new WeakMap<Electron.WebContents, GuestVisibility>();

/**
 * Tells the page in a webview whether it is on screen. Electron answers `document.visibilityState`
 * there from the window alone, so a page behind another one believes someone is looking at it. An
 * app that alerts only while it is hidden would then stay quiet.
 */
export function setGuestShown(guest: Electron.WebContents, shown: boolean): void {
  const known = guests.get(guest);
  if (known) {
    known.shown = shown;
    known.tell();
    return;
  }
  const internals = guest as Electron.WebContents & GuestInternals;
  const send = internals._sendInternal;
  if (send === undefined) return;
  let windowState: unknown = "visible";
  const visibility: GuestVisibility = {
    shown,
    tell: () => send.call(guest, VISIBILITY_CHANNEL, visibility.shown ? windowState : "hidden"),
  };
  guests.set(guest, visibility);
  // Electron sends the window's state through here when it changes.
  internals._sendInternal = (channel, ...args) => {
    if (channel !== VISIBILITY_CHANNEL) {
      send.call(guest, channel, ...args);
      return;
    }
    windowState = args[0];
    visibility.tell();
  };
  // Every page starts out believing it is visible.
  guest.on("dom-ready", visibility.tell);
  visibility.tell();
}
