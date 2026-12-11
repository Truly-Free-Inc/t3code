import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { Bot, BotAuditListResult, BotKillSwitchResult, BotUpsertInput } from "./bots.ts";
import { DEFAULT_SERVER_SETTINGS } from "./settings.ts";

const decodeUpsert = Schema.decodeUnknownSync(BotUpsertInput);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeAuditPage = Schema.decodeSync(BotAuditListResult);
const encodeAuditPage = Schema.encodeSync(BotAuditListResult);
const decodeKillSwitch = Schema.decodeSync(BotKillSwitchResult);
const encodeKillSwitch = Schema.encodeSync(BotKillSwitchResult);

const upsert = {
  name: "Helper",
  kind: "personal",
  instructions: "Answer briefly.",
  modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
  runtimeMode: "approval-required",
  projectId: "project-1",
  workspaceStrategy: { type: "root" },
  toolPolicy: { mcpServers: [], allow: ["Read", "mcp__t3-code__t3_thread_read"], deny: ["Bash"] },
  wake: { mentions: true, directMessages: true, routines: false },
  enabled: true,
};

describe("bots contract", () => {
  it("decodes a bot upsert with a tool policy", () => {
    expect(decodeUpsert(upsert).toolPolicy.allow).toEqual(["Read", "mcp__t3-code__t3_thread_read"]);
  });

  it("refuses a kind other than personal or team", () => {
    expect(() => decodeUpsert({ ...upsert, kind: "everyone" })).toThrow();
  });

  it("decodes a stored bot", () => {
    const bot = decodeBot({
      ...upsert,
      id: "bot-1",
      owner: "owner",
      rulesRev: 1,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
    expect(bot.rulesRev).toBe(1);
  });

  it("turns bots on by default, in full access", () => {
    expect(DEFAULT_SERVER_SETTINGS.botsEnabled).toBe(true);
    expect(DEFAULT_SERVER_SETTINGS.botsDefaultRuntimeMode).toBe("full-access");
  });

  it("round-trips audit entries, keeping kinds it doesn't know", () => {
    const page = {
      entries: [
        {
          id: 2,
          at: "2026-12-09T00:00:00.000Z",
          botId: "bot-1",
          asker: "team-relay:p1",
          channel: "team-relay",
          kind: "kill_switch",
          subject: "bot",
          outcome: "done",
          ref: null,
        },
        {
          id: 1,
          at: "2026-12-09T00:00:00.000Z",
          botId: "bot-1",
          asker: null,
          channel: null,
          kind: "from-a-newer-server",
          subject: "x",
          outcome: "ok",
          ref: null,
        },
      ],
      hasMore: false,
    };
    const decoded = decodeAuditPage(page);
    expect(encodeAuditPage(decoded)).toEqual(page);
  });

  it("round-trips a kill switch result whose steps can fail or not apply", () => {
    const result = {
      botId: "bot-1",
      auditId: 7,
      at: "2026-12-09T00:00:00.000Z",
      drill: true,
      botDisabled: { outcome: "done" },
      routinesPaused: { outcome: "done" },
      slackRevoked: { outcome: "not-applicable" },
      trusphereDisabled: { outcome: "failed", detail: "TruSphere answered 503" },
    } as const;
    const decoded = decodeKillSwitch(result);
    expect(encodeKillSwitch(decoded)).toEqual(result);
  });
});
