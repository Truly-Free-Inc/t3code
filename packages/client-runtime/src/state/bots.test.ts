import { BotId, type BotKillSwitchResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botKillSwitchRows, botKillSwitchSettled } from "./bots.ts";

const base: BotKillSwitchResult = {
  botId: BotId.make("bot-1"),
  auditId: 7,
  at: "2026-12-11T00:00:00.000Z",
  drill: false,
  botDisabled: { outcome: "done" },
  routinesPaused: { outcome: "done" },
  slackRevoked: { outcome: "not-applicable" },
  trusphereDisabled: { outcome: "failed", detail: "timeout" },
};

describe("botKillSwitchRows", () => {
  it("shows the four steps for servers without per-system cleanup", () => {
    const rows = botKillSwitchRows(base);
    expect(rows.map((row) => [row.system, row.status, row.retryable])).toEqual([
      ["botDisabled", "confirmed", false],
      ["routinesPaused", "confirmed", false],
      ["slackRevoked", "not_applicable", false],
      ["trusphereDisabled", "failed", true],
    ]);
    expect(botKillSwitchSettled(rows)).toBe(false);
  });

  it("orders known systems first and keeps ones this client doesn't know", () => {
    const rows = botKillSwitchRows({
      ...base,
      systems: {
        zeta: { status: "confirmed" },
        slack: { status: "failed", retryable: false },
        worker: { status: "confirmed" },
      },
    });
    expect(rows.map((row) => row.system)).toEqual(["worker", "slack", "zeta"]);
    expect(rows[1]?.retryable).toBe(false);
    expect(botKillSwitchSettled(rows.filter((row) => row.system !== "slack"))).toBe(true);
  });
});
