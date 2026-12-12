import { describe, expect, it } from "vite-plus/test";

import type { BotAbilitiesState, BotId, GatewayAbilityView } from "@t3tools/contracts";

import {
  DEFAULT_BOT_ALLOW_GLOBS,
  applyBotAbilityLevels,
  botLocalMcpAllowed,
  botPresetLevels,
  botProfileLevels,
  canViewBotAdvanced,
  gatewayAbilityGroups,
  gatewayAbilityLevels,
  botAbilityLevel,
  checkBotGlobs,
  setBotAbilityLevel,
} from "./botAbilities.logic";

describe("bot abilities", () => {
  it("gives a new bot every ability at its fullest", () => {
    expect(botAbilityLevel("files", DEFAULT_BOT_ALLOW_GLOBS, [])).toBe("act");
    expect(botAbilityLevel("browser", DEFAULT_BOT_ALLOW_GLOBS, [])).toBe("act");
    expect(botAbilityLevel("botOps", DEFAULT_BOT_ALLOW_GLOBS, [])).toBe("act");
  });

  it("reads levels through the fence, deny included", () => {
    expect(botAbilityLevel("files", ["Read", "Write"], ["Write"])).toBe("read");
    expect(botAbilityLevel("files", ["*"], [])).toBe("act");
    expect(botAbilityLevel("browser", ["Read"], [])).toBe("off");
  });

  it("swaps one ability's globs and keeps custom lines", () => {
    const allow = ["mcp__custom__search", "Read", "Write", "Edit", "Glob", "Grep"];
    expect(setBotAbilityLevel(allow, "files", "read", "brain")).toEqual([
      "mcp__custom__search",
      "Read",
      "Glob",
      "Grep",
    ]);
    expect(setBotAbilityLevel(allow, "files", "off", "brain")).toEqual(["mcp__custom__search"]);
  });

  it("adds shell commands only for an attached project", () => {
    expect(setBotAbilityLevel([], "files", "act", "project")).toContain("Bash");
    expect(setBotAbilityLevel([], "files", "act", "brain")).not.toContain("Bash");
  });
});

describe("checkBotGlobs", () => {
  it("flags invalid patterns and unattached servers by line", () => {
    expect(checkBotGlobs("Read\n\nbad glob[\nmcp__linear__*\nmcp__t3-code__x", ["github"])).toEqual(
      [
        { kind: "invalid", line: 3, glob: "bad glob[" },
        { kind: "unattachedServer", line: 4, glob: "mcp__linear__*", server: "linear" },
      ],
    );
  });
});

describe("presets and roles", () => {
  it("applies a template's levels and keeps custom lines", () => {
    const allow = applyBotAbilityLevels(
      ["mcp__custom__x", ...DEFAULT_BOT_ALLOW_GLOBS],
      botPresetLevels("blank"),
      "brain",
    );
    expect(allow).toContain("mcp__custom__x");
    expect(botAbilityLevel("files", allow, [])).toBe("act");
    expect(botAbilityLevel("browser", allow, [])).toBe("off");
    expect(botAbilityLevel("botOps", allow, [])).toBe("off");
  });

  it("defaults by focus and keeps compliance read-only", () => {
    expect(botProfileLevels("compliance_officer").files).toBe("read");
    expect(botProfileLevels(null)).toEqual(botProfileLevels("engineer"));
  });

  it("shows Advanced to builders only and keeps local MCP servers off Team bots", () => {
    expect(canViewBotAdvanced("employee")).toBe(false);
    expect(canViewBotAdvanced("compliance_officer")).toBe(false);
    expect(canViewBotAdvanced("bot_builder")).toBe(true);
    expect(botLocalMcpAllowed("personal", false)).toBe(true);
    expect(botLocalMcpAllowed("team", false)).toBe(false);
    expect(botLocalMcpAllowed("team", true)).toBe(true);
  });
});

describe("gateway abilities", () => {
  const ability = (patch: Partial<GatewayAbilityView>): GatewayAbilityView => ({
    id: "gw.x",
    title: "X",
    summary: "",
    category: "company",
    locality: "trusphere_gateway",
    catalogServerId: null,
    toolsets: [],
    toolCount: { read: 1, write: 1 },
    supportsReadOnly: true,
    actsSummary: "bot_on_behalf_of",
    actsDetail: "",
    currentAccess: "off",
    effectiveAccess: "off",
    blockedReason: null,
    blockedExplanation: null,
    canRequestAccess: false,
    connectionState: "not_needed",
    connectProvider: null,
    exceptionExpiresAt: null,
    autoPrivateConversation: false,
    ...patch,
  });

  it("groups gateway rows by category and leaves workspace rows to the fence", () => {
    const state = {
      abilities: [
        ability({ id: "gw.calendar", category: "personal_apps" }),
        ability({ id: "local.brain", category: "workspace", locality: "local_or_hosted" }),
        ability({ id: "gw.tickets" }),
      ],
    } as unknown as BotAbilitiesState & { botId: BotId };
    expect(
      gatewayAbilityGroups(state).map((group) => [
        group.category,
        group.abilities.map((row) => row.id),
      ]),
    ).toEqual([
      ["company", ["gw.tickets"]],
      ["personal_apps", ["gw.calendar"]],
    ]);
  });

  it("offers Read only where the ability supports it", () => {
    expect(gatewayAbilityLevels(ability({ supportsReadOnly: false }))).toEqual([
      "off",
      "read_write",
    ]);
  });
});
