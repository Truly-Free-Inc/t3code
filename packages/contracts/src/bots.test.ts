import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { Bot, BotUpsertInput } from "./bots.ts";
import { DEFAULT_SERVER_SETTINGS } from "./settings.ts";

const decodeUpsert = Schema.decodeUnknownSync(BotUpsertInput);
const decodeBot = Schema.decodeUnknownSync(Bot);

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

  it("keeps bots off until the Labs flag is on", () => {
    expect(DEFAULT_SERVER_SETTINGS.botsEnabled).toBe(false);
  });
});
