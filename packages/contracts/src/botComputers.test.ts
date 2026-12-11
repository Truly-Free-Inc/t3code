import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  BOT_COMPUTER_LEASE_HEARTBEAT_MS,
  BOT_COMPUTER_LEASE_TTL_MS,
  BOT_COMPUTER_SCREEN_CLOSE,
  BotCodingRun,
  BotComputerAction,
  BotComputerScreenHello,
  BotComputerScreenQuery,
  BotComputerStatus,
  DEFAULT_BOT_COMPUTER_ACCESS,
} from "./botComputers.ts";

const decodeAction = Schema.decodeUnknownSync(BotComputerAction);
const decodeQuery = Schema.decodeUnknownSync(BotComputerScreenQuery);
const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
};

describe("Bot Computer contracts", () => {
  it("lets only owners watch or control by default", () => {
    expect(DEFAULT_BOT_COMPUTER_ACCESS.watch).toEqual({ who: "owners", people: [] });
    expect(DEFAULT_BOT_COMPUTER_ACCESS.control).toEqual({ who: "owners", people: [] });
  });

  it("round-trips a computer under leased control with a coding run", () => {
    roundTrips(BotComputerStatus, {
      state: "awake",
      gcpZone: "us-central1-a",
      gcpInstanceName: "bot-pc-1",
      error: null,
      lastUsedAt: 1,
      activeViewers: [{ personId: "p1", displayName: "Ann" }],
      lease: {
        leaseId: "l1",
        generation: 3,
        holderPersonId: "p1",
        holderName: "Ann",
        privateSetupMode: true,
        until: 2,
      },
      activeCodingRunCount: 1,
      access: { ...DEFAULT_BOT_COMPUTER_ACCESS, watch: { who: "people", people: ["p2"] } },
    });
    roundTrips(BotCodingRun, {
      runId: "r1",
      botId: "bot-1",
      repo: "org/repo",
      baseBranch: "main",
      requesterPersonId: "p1",
      initiatingConversationKey: "g:general",
      phase: "opening_pr",
      prUrl: null,
      timeoutAt: 3,
      error: null,
    });
  });

  it("requires typed confirmation for disk-destroying actions", () => {
    roundTrips(BotComputerAction, { _tag: "delete", confirmName: "OpsBot" });
    expect(() => decodeAction({ _tag: "rebuild" })).toThrow();
  });

  it("reads the viewer socket's query, with a lease only in control mode", () => {
    expect(decodeQuery({ mode: "view" })).toEqual({ mode: "view" });
    expect(decodeQuery({ mode: "control", leaseId: "l1", generation: "3" })).toEqual({
      mode: "control",
      leaseId: "l1",
      generation: 3,
    });
    expect(() => decodeQuery({ mode: "control", leaseId: "l1", generation: "0" })).toThrow();
    roundTrips(BotComputerScreenHello, {
      type: "hello",
      mode: "view",
      viewOnly: true,
      lease: null,
      blanked: false,
    });
  });

  it("renews a lease well inside its expiry and keeps close codes distinct", () => {
    expect(BOT_COMPUTER_LEASE_TTL_MS / BOT_COMPUTER_LEASE_HEARTBEAT_MS).toBeGreaterThanOrEqual(3);
    const codes = Object.values(BOT_COMPUTER_SCREEN_CLOSE);
    expect(new Set(codes).size).toBe(codes.length);
    expect(BOT_COMPUTER_SCREEN_CLOSE.privateSetup).toBe(4423);
  });
});
