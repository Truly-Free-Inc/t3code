import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AbilityValidationIssue,
  BotAbilitiesState,
  BotAbilitiesUpdateInput,
  type GatewayAbilityView,
} from "./mcpGateway.ts";

const decodeState = Schema.decodeUnknownSync(BotAbilitiesState);
const decodeUpdate = Schema.decodeUnknownSync(BotAbilitiesUpdateInput);
const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
};

const calendar: GatewayAbilityView = {
  id: "gw.google_calendar",
  title: "Use your Google Calendar",
  summary: "Check availability and create events on your behalf.",
  category: "personal_apps",
  locality: "trusphere_gateway",
  catalogServerId: "google-calendar",
  toolsets: ["google:calendar"],
  toolCount: { read: 3, write: 2 },
  supportsReadOnly: true,
  actsSummary: "person_oauth",
  actsDetail: "Uses your own Google account",
  currentAccess: "read_write",
  effectiveAccess: "off",
  blockedReason: null,
  blockedExplanation: null,
  canRequestAccess: false,
  connectionState: "connect_required",
  connectProvider: "google",
  exceptionExpiresAt: null,
  autoPrivateConversation: false,
};

const state = {
  botId: "bot-1",
  gatewayAttached: true,
  gatewayEndpoint: "https://trusphere.test/mcp/gateway/bots/bot-1",
  gatewayHealth: "connected",
  policyRevision: 4,
  activeToolCount: 24,
  softToolBudget: 50,
  plainLanguageSummary: "Ops Bot can file tickets for whoever asks.",
  canViewAdvanced: true,
  abilities: [
    calendar,
    {
      ...calendar,
      id: "gw.hr_payroll_finance",
      title: "HR, payroll, contracts and payments",
      category: "restricted",
      actsSummary: "bot_on_behalf_of",
      currentAccess: "off",
      blockedReason: "hard_no",
      blockedExplanation: "Blocked by org safety policy.",
      connectionState: "not_needed",
      connectProvider: null,
    },
  ],
  advancedPolicy: {
    allowGlobs: ["mcp__local_dev__query_*"],
    denyGlobs: ["Bash"],
    localMcpServers: ["local_dev"],
    allowLocalMcpServersByPolicy: false,
    customGatewayOverride: null,
  },
};

describe("MCP gateway contracts", () => {
  it("round-trips a bot's abilities with Advanced overrides", () => {
    roundTrips(BotAbilitiesState, state);
  });

  it("drops an ability row it can't read instead of failing the state", () => {
    const decoded = decodeState({
      ...state,
      abilities: [calendar, { ...calendar, id: "gw.future", category: "holodeck" }],
    });
    expect(decoded.abilities.map((ability) => ability.id)).toEqual(["gw.google_calendar"]);
  });

  it("round-trips an update and a validation issue", () => {
    roundTrips(BotAbilitiesUpdateInput, {
      botId: "bot-1",
      abilities: [{ id: "gw.google_calendar", access: "read" }],
      advancedOverride: { allowGlobs: [], denyGlobs: ["Bash"], localMcpServers: [] },
    });
    roundTrips(AbilityValidationIssue, {
      severity: "error",
      field: "allow",
      code: "BLOCKED_BY_HARD_NO",
      message: "This tool can never run.",
      line: 2,
    });
  });

  it("refuses an access level it doesn't know", () => {
    expect(() =>
      decodeUpdate({
        botId: "bot-1",
        abilities: [{ id: "gw.slack", access: "admin" }],
      }),
    ).toThrow();
  });
});
