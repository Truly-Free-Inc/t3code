import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { BotBehaviours, BotSkillSaveInput, DEFAULT_BOT_BEHAVIOURS } from "./botSkills.ts";

const decodeSave = Schema.decodeUnknownSync(BotSkillSaveInput);
const decodeBehaviours = Schema.decodeUnknownSync(BotBehaviours);

const save = {
  botId: "bot-1",
  name: "weekly-report",
  description: "Writes the weekly report.",
  body: "# Weekly report\n\nRead the numbers, then write.",
  files: [{ path: "templates/report.md", content: "## {{week}}" }],
};

describe("bot skills contract", () => {
  it("decodes a skill with files under its own folder", () => {
    expect(decodeSave(save).files.map((file) => file.path)).toEqual(["templates/report.md"]);
  });

  it("refuses a file path that leaves the skill's folder", () => {
    for (const path of ["../escape.md", "/etc/passwd", "a/../../b", "a\\b", "SKILL.md"]) {
      expect(() => decodeSave({ ...save, files: [{ path, content: "x" }] })).toThrow();
    }
  });

  it("refuses a skill name a provider would not load", () => {
    expect(() => decodeSave({ ...save, name: "Weekly Report" })).toThrow();
    expect(() => decodeSave({ ...save, name: "../x" })).toThrow();
  });

  it("keeps every built-in behaviour off by default", () => {
    expect(DEFAULT_BOT_BEHAVIOURS.proactive.enabled).toBe(false);
    expect(DEFAULT_BOT_BEHAVIOURS.intro.enabled).toBe(false);
    expect(DEFAULT_BOT_BEHAVIOURS.checkIn.enabled).toBe(false);
    expect(decodeBehaviours({})).toEqual(DEFAULT_BOT_BEHAVIOURS);
  });

  it("refuses a proactive interval under 15 minutes", () => {
    expect(() =>
      decodeBehaviours({ proactive: { enabled: true, intervalMinutes: 5, instruction: "Look." } }),
    ).toThrow();
    expect(
      decodeBehaviours({ proactive: { enabled: true, intervalMinutes: 15, instruction: "Look." } })
        .proactive.intervalMinutes,
    ).toBe(15);
  });
});
