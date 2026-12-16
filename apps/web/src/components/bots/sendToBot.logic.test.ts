import { EnvironmentId, type TeamRelayBot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeTestLocalBot } from "../sidebar/sidebarTestFixtures";
import {
  BOT_HANDOFF_MAX_TEXT_LENGTH,
  buildBotTargets,
  duplicateBotNames,
  formatBotHandoff,
  planHandoff,
  type BotHandoff,
  type RelayBotGroup,
} from "./sendToBot.logic";

const HOME = EnvironmentId.make("env-home");
const LAPTOP = EnvironmentId.make("env-laptop");

const relayBot = (overrides: Partial<TeamRelayBot> & Pick<TeamRelayBot, "pubkey" | "name">) =>
  ({
    id: `relay-${overrides.pubkey}`,
    kind: "team",
    ownerId: "person-other",
    host: "hostpubkey0123456789",
    registeredAt: "2026-12-01T00:00:00.000Z",
    approvedAt: "2026-12-01T00:00:00.000Z",
    approvedBy: "admin",
    disabledAt: null,
    disabledBy: null,
    ...overrides,
  }) satisfies TeamRelayBot;

const relayGroup = (bots: ReadonlyArray<TeamRelayBot>, canMessage = true): RelayBotGroup => ({
  environmentId: HOME,
  canMessage,
  myPersonId: "person-me",
  bots,
  ownerName: (id) => (id === "person-other" ? "Pat" : null),
});

const handoff: BotHandoff = {
  source: {
    area: "Work",
    module: "Tickets",
    itemRef: "#4242",
    title: "Fixture: printer jams on tray 2",
    section: "Comment by Fixture Person",
    links: [{ label: "TruSphere", url: "https://trusphere.example.test/tickets/4242" }],
  },
  selectedText: "  Line one with ``` a fence\n\tindented line two  \n",
};

describe("buildBotTargets", () => {
  it("keeps same-named bots apart by stable id and tells them apart by server or host", () => {
    const targets = buildBotTargets(
      [
        {
          environmentId: HOME,
          label: "Home Mac",
          canMessage: true,
          bots: [makeTestLocalBot(1, "Scout")],
        },
        {
          environmentId: LAPTOP,
          label: "Laptop",
          canMessage: true,
          bots: [makeTestLocalBot(1, "Scout")],
        },
      ],
      relayGroup([relayBot({ pubkey: "pk-scout", name: "Scout" })]),
    );
    expect(targets.map((target) => target.id)).toEqual([
      "local:env-home:bot-1",
      "local:env-laptop:bot-1",
      "relay:env-home:pk-scout",
    ]);
    expect(targets.map((target) => target.detail)).toEqual([
      { server: "Home Mac" },
      { server: "Laptop" },
      { owner: "Pat", mine: false, host: "hostpubk" },
    ]);
    expect(duplicateBotNames(targets)).toEqual(new Set(["scout"]));
  });

  it("says why each ineligible entry can't take a handoff and lists sendable ones first", () => {
    const disabledLocal = { ...makeTestLocalBot(2, "Atlas"), enabled: false };
    const targets = buildBotTargets(
      [{ environmentId: HOME, label: "Home", canMessage: true, bots: [disabledLocal] }],
      relayGroup([
        relayBot({ pubkey: "pk-off", name: "Off", disabledAt: "2026-12-02T00:00:00.000Z" }),
        relayBot({ pubkey: "pk-new", name: "New", approvedAt: null }),
        relayBot({ pubkey: "pk-theirs", name: "Theirs", kind: "personal" }),
        relayBot({ pubkey: "pk-mine", name: "Mine", kind: "personal", ownerId: "person-me" }),
        relayBot({ pubkey: "pk-live", name: "Zed" }),
      ]),
    );
    expect(targets.map((target) => [target.name, target.ineligible])).toEqual([
      ["Zed", null],
      ["Atlas", "bot-disabled"],
      ["Mine", "relay-personal-elsewhere"],
      ["New", "relay-bot-pending"],
      ["Off", "relay-bot-disabled"],
      ["Theirs", "relay-personal-not-yours"],
    ]);
  });

  it("refuses everything the caller may not message", () => {
    const targets = buildBotTargets(
      [
        {
          environmentId: HOME,
          label: "Home",
          canMessage: false,
          bots: [makeTestLocalBot(1, "Scout")],
        },
      ],
      relayGroup([relayBot({ pubkey: "pk-live", name: "Live" })], false),
    );
    expect(targets.map((target) => target.ineligible)).toEqual([
      "relay-no-permission",
      "no-permission",
    ]);
  });

  it("does not offer my own bot twice when the relay lists it too", () => {
    const local = makeTestLocalBot(7, "Helper");
    const targets = buildBotTargets(
      [{ environmentId: HOME, label: "Home", canMessage: true, bots: [local] }],
      relayGroup([
        relayBot({ pubkey: "pk-helper", name: "Helper", id: local.id, ownerId: "person-me" }),
        relayBot({ pubkey: "pk-other-helper", name: "Helper", id: local.id }),
      ]),
    );
    expect(targets.map((target) => target.id)).toEqual([
      "local:env-home:bot-7",
      "relay:env-home:pk-other-helper",
    ]);
  });
});

describe("formatBotHandoff", () => {
  it("carries the selection verbatim, fenced so it can't be cut short, with its source", () => {
    const result = formatBotHandoff(handoff, "  Draft a reply  ");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain(`\n\`\`\`\`text\n${handoff.selectedText}\n\`\`\`\``);
    expect(result.text.startsWith("Draft a reply\n")).toBe(true);
    expect(result.text).toContain("Work · Tickets #4242: Fixture: printer jams on tray 2");
    expect(result.text).toContain("Section: Comment by Fixture Person");
    expect(result.text).toContain("TruSphere: https://trusphere.example.test/tickets/4242");
    expect(result.text).toContain("You may not have access to this source");
  });

  it("refuses empty and overlong text instead of trimming it", () => {
    expect(formatBotHandoff({ ...handoff, selectedText: " \n " }, "")).toEqual({
      ok: false,
      reason: "empty",
    });
    const long = formatBotHandoff(
      { ...handoff, selectedText: "x".repeat(BOT_HANDOFF_MAX_TEXT_LENGTH) },
      "",
    );
    expect(long.ok).toBe(false);
    expect(long.ok ? null : long.reason).toBe("too-long");
  });

  it("hands off a whole item from its text when nothing is selected", () => {
    const result = formatBotHandoff({ ...handoff, selectedText: null, itemText: "Whole item" }, "");
    expect(result.ok && result.text).toContain("The item (verbatim):\n```text\nWhole item\n```");
  });
});

describe("planHandoff", () => {
  it("never shortens or replaces an existing draft", () => {
    expect(planHandoff("my draft", "HANDOFF", "keep-separate")).toEqual({
      send: "HANDOFF",
      draft: "my draft",
    });
    expect(planHandoff("my draft\n", "HANDOFF", "send-draft-first")).toEqual({
      send: "my draft\n\nHANDOFF",
      draft: "my draft\n",
    });
    expect(planHandoff("my draft", "HANDOFF", "add-to-draft")).toEqual({
      send: null,
      draft: "my draft\n\nHANDOFF",
    });
    expect(planHandoff("", "HANDOFF", "add-to-draft")).toEqual({ send: null, draft: "HANDOFF" });
  });
});
