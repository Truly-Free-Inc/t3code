import type { TeamRelayOrgRole, TeamRelayStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { visibleCommsTabs } from "./comms.logic";

const connected = (
  orgRole: TeamRelayOrgRole,
  permissions: { invites?: "add" | "request" | "none"; complianceOfficer?: boolean } = {},
): TeamRelayStatus => ({
  url: "wss://relay.test",
  pubkey: "a".repeat(64),
  state: "connected",
  identity: { personId: "p1", email: "a@x.test", displayName: "A", orgRole },
  detail: null,
  permissions: {
    confidentialMode: false,
    complianceOfficer: permissions.complianceOfficer ?? false,
    invites: permissions.invites ?? "none",
  },
  googleNonces: null,
  complianceSession: null,
});

describe("visibleCommsTabs", () => {
  it("shows admin tabs only to relay Admins and Super Admins", () => {
    expect(visibleCommsTabs({ botsEnabled: true, status: connected("super_admin") })).toEqual([
      "chat",
      "bots",
      "people",
      "org",
    ]);
    expect(visibleCommsTabs({ botsEnabled: true, status: connected("admin") })).toEqual([
      "chat",
      "bots",
      "people",
      "org",
    ]);
    expect(visibleCommsTabs({ botsEnabled: true, status: connected("member") })).toEqual([
      "chat",
      "bots",
    ]);
    expect(
      visibleCommsTabs({ botsEnabled: true, status: connected("multi_channel_guest") }),
    ).toEqual(["chat", "bots"]);
  });

  it("hides Bots while the bots flag is off", () => {
    expect(visibleCommsTabs({ botsEnabled: false, status: connected("admin") })).toEqual([
      "chat",
      "people",
      "org",
    ]);
  });

  it("gives a Member who may invite People, and an officer Compliance", () => {
    expect(
      visibleCommsTabs({ botsEnabled: false, status: connected("member", { invites: "request" }) }),
    ).toEqual(["chat", "people"]);
    expect(
      visibleCommsTabs({
        botsEnabled: false,
        status: connected("member", { complianceOfficer: true }),
      }),
    ).toEqual(["chat", "compliance"]);
  });

  it("shows only Chat (and Bots) until the relay knows who this is", () => {
    expect(visibleCommsTabs({ botsEnabled: true, status: null })).toEqual(["chat", "bots"]);
    expect(
      visibleCommsTabs({
        botsEnabled: false,
        status: { ...connected("admin"), state: "unbound", identity: null },
      }),
    ).toEqual(["chat"]);
  });
});
