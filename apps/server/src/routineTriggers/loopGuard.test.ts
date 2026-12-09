import { describe, expect, it } from "@effect/vitest";

import { checkLoopGuard, formatHopMarker, parseHopMarker, RecentTriggers } from "./loopGuard.ts";

const person = { authorIsSelf: false, authorIsBot: false, hops: 0 };

describe("routine loop guard", () => {
  it("ignores the bot's own and other bots' messages unless the routine allows bots", () => {
    expect(checkLoopGuard(person, { allowBots: false })).toBeNull();
    expect(checkLoopGuard({ ...person, authorIsSelf: true }, { allowBots: false })).toBe(
      "own_message",
    );
    expect(checkLoopGuard({ ...person, authorIsBot: true, hops: 1 }, { allowBots: false })).toBe(
      "bot_message",
    );
    expect(
      checkLoopGuard({ ...person, authorIsBot: true, hops: 1 }, { allowBots: true }),
    ).toBeNull();
  });

  it("stops a bot-to-bot chain after 3 hops even when bots are allowed", () => {
    expect(checkLoopGuard({ ...person, authorIsBot: true, hops: 2 }, { allowBots: true })).toBe(
      null,
    );
    expect(checkLoopGuard({ ...person, authorIsSelf: true, hops: 3 }, { allowBots: true })).toBe(
      "max_hops",
    );
  });

  it("suppresses an identical trigger within 120 s, per routine", () => {
    const recent = new RecentTriggers();
    expect(recent.admit("task-1", "C1|hello", 0)).toBe(true);
    expect(recent.admit("task-1", "C1|hello", 119_000)).toBe(false);
    expect(recent.admit("task-2", "C1|hello", 119_000)).toBe(true);
    expect(recent.admit("task-1", "C1|other", 119_000)).toBe(true);
    expect(recent.admit("task-1", "C1|hello", 240_000)).toBe(true);
  });

  it("carries the hop count through a marker in posted text", () => {
    const text = `Done.\n\n${formatHopMarker(2)}`;
    expect(parseHopMarker(text)).toBe(2);
    expect(parseHopMarker("no marker")).toBeUndefined();
  });
});
