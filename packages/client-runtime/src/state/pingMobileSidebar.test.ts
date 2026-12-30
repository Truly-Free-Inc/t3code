import { describe, expect, it } from "vite-plus/test";
import { phoneSidebar, phoneSidebarImport } from "./pingMobileSidebar.ts";
import { EMPTY_MESSAGING_PREFS } from "./teamRelayMessagingActions.ts";
import { messagingLayout } from "./teamRelayMessagingPrefs.ts";

const scope = "account";
const device = {
  ...EMPTY_MESSAGING_PREFS,
  sections: {
    [scope]: { collapsed: [], custom: [{ id: "old", name: "Work", keys: ["g:plans"] }] },
  },
  pinnedConversations: ["g:general", "g:another-org"],
  notifyOverrides: { "g:general": "nothing", "g:another-org": "nothing" } as const,
};
describe("phone sidebar migration", () => {
  it("leaves the device file untouched when disabling sync after a remote unmute", () => {
    const before = structuredClone(device);
    const synced = phoneSidebar(device, scope, {
      "mute:g:general": { id: "mute:g:general", value: { muted: false }, updatedAt: 10 },
    });
    expect(synced.prefs.notifyOverrides["g:general"]).toBeUndefined();
    const off = phoneSidebar(device, scope, null);
    expect(off.prefs).toEqual(before);
    expect(off.layout).toEqual(messagingLayout(before, scope));
  });
  it("imports only this account's entries without reviving a removed star or reordering its conversation", () => {
    const input = phoneSidebarImport(
      { "star:g:general": { id: "star:g:general", value: null, updatedAt: 123 } },
      device,
      scope,
      new Set(["g:general", "g:plans"]),
    );
    expect(input.import).toBe(true);
    expect(input.changes.map((c) => c.id)).toEqual([
      expect.stringMatching(/^section:device-/),
      "section:muted",
      "place:g:plans",
      "mute:g:general",
    ]);
    const fresh = phoneSidebarImport({}, device, scope, new Set(["g:general", "g:plans"]));
    expect(fresh.changes).toContainEqual({ id: "order:g:general", value: { order: 0 } });
    expect(fresh.changes).toContainEqual({ id: "star:g:general", value: { starred: true } });
  });
});
