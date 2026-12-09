import type { TeamRelayOrgRole, TeamRelayStatus } from "@t3tools/contracts";

export type CommsTab = "chat" | "bots" | "people" | "org" | "compliance";

export const COMMS_TAB_PATHS = {
  chat: "/comms/chat",
  bots: "/comms/bots",
  people: "/comms/people",
  org: "/comms/org",
  compliance: "/comms/compliance",
} as const satisfies Record<CommsTab, string>;

export const isRelayAdminRole = (role: TeamRelayOrgRole | null) =>
  role === "super_admin" || role === "admin";

/**
 * The Comms tabs this person sees. The relay decides every call; tabs only hide what it would
 * refuse. People also serves a Member who may invite, and Compliance follows the officer grant,
 * not the role.
 */
export function visibleCommsTabs(input: {
  readonly botsEnabled: boolean;
  readonly status: TeamRelayStatus | null;
}): ReadonlyArray<CommsTab> {
  const { status } = input;
  const role = status?.state === "connected" ? (status.identity?.orgRole ?? null) : null;
  const admin = isRelayAdminRole(role);
  const invites = status?.permissions?.invites ?? "none";
  const officer = status?.permissions?.complianceOfficer === true;
  const tabs: CommsTab[] = ["chat"];
  if (input.botsEnabled) tabs.push("bots");
  if (admin || (role === "member" && invites !== "none")) tabs.push("people");
  if (admin) tabs.push("org");
  if (role !== null && officer) tabs.push("compliance");
  return tabs;
}
