import type { WebContents } from "electron";
import { expect, it } from "vite-plus/test";

import { setGuestShown } from "./guestVisibility.ts";

const VISIBILITY = "GUEST_INSTANCE_VISIBILITY_CHANGE";

it("keeps a page hidden while another one covers it, whatever its window does", () => {
  const told: unknown[] = [];
  const loaded: Array<() => void> = [];
  const guest = {
    _sendInternal: (channel: string, state: unknown) =>
      void told.push(channel === VISIBILITY ? state : channel),
    on: (_event: "dom-ready", listener: () => void) => void loaded.push(listener),
  };
  const last = () => told.at(-1);

  setGuestShown(guest as unknown as WebContents, false);
  expect(last()).toBe("hidden");
  // What Electron sends when the window is restored, and what a page assumes when it loads.
  guest._sendInternal(VISIBILITY, "visible");
  expect(last()).toBe("hidden");
  for (const reload of loaded) reload();
  expect(last()).toBe("hidden");

  setGuestShown(guest as unknown as WebContents, true);
  expect(last()).toBe("visible");
  guest._sendInternal(VISIBILITY, "hidden");
  expect(last()).toBe("hidden");

  guest._sendInternal("another message", undefined);
  expect(last()).toBe("another message");
});
