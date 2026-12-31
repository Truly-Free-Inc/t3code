import { pingInbox } from "./teamRelayMessaging.ts";
import { describe, expect, it } from "vite-plus/test";
import { phoneInboxRows, phoneSidebar, phoneSidebarImport } from "./pingMobileSidebar.ts";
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
    expect(fresh.changes.some((c) => c.id.startsWith("order:"))).toBe(false);
    expect(fresh.changes).toContainEqual({ id: "star:g:general", value: { starred: true } });
  });
});

it("uses the overview before live pings when marking confidential rows fresh and omits unjoined channels", () => {
  const overview = {
    me: "me",
    people: [],
    confidentialMode: true,
    confidentialPeers: [{ peer: "person", lastActivityAt: 10 }],
    channels: [
      {
        groupId: "other",
        name: "Other",
        member: false,
        kind: "public" as const,
        members: [],
        lastActivityAt: 1,
      },
    ],
  };
  const rows = pingInbox(overview, null, 0, device, "", "You", "File").flatMap((s) => s.rows);
  const synced = phoneInboxRows(overview, rows, { "c:person": 11 }, null);
  expect(synced).toMatchObject([{ key: "c:person", fresh: true, badge: "•" }]);
  expect(phoneInboxRows(overview, rows, { "c:person": 11 }, "c:person")[0]).toMatchObject({
    fresh: false,
  });
});
it("syncs only mutes with Notifications alone, preserving layout for the later sidebar import", () => {
  const keys = new Set(["g:general", "g:plans"]);
  const input = phoneSidebarImport({}, device, scope, keys, "mutes");
  expect(input.changes).toEqual([{ id: "mute:g:general", value: { muted: true } }]);
  const entries = {
    "mute:g:general": { id: "mute:g:general" as const, value: { muted: false }, updatedAt: 1 },
  };
  const merged = phoneSidebar(device, scope, entries, false);
  expect(merged.layout).toEqual(messagingLayout(device, scope));
  expect(merged.prefs.pinnedConversations).toEqual(device.pinnedConversations);
  expect(merged.prefs.notifyOverrides["g:general"]).toBeUndefined();
  expect(
    phoneSidebarImport({}, device, scope, keys, "layout").changes.some((c) =>
      c.id.startsWith("mute:"),
    ),
  ).toBe(false);
});
