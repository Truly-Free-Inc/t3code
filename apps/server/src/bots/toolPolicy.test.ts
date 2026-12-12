import { assert, describe, it } from "@effect/vitest";

import {
  botBuiltInTools,
  botMcpServerAllowed,
  BOT_MESSAGE_OWNER_TOOL,
  BOT_REQUEST_SECRET_TOOL,
  BOT_SKILL_PROPOSE_TOOL,
  botSkillInvocationAllowed,
  botToolAllowed,
  botToolHardNo,
  claudeDisallowedToolsForBot,
} from "./toolPolicy.ts";

const policy = {
  mcpServers: ["trusphere"],
  allow: ["Read", "Grep", "mcp__trusphere__tickets_*", "mcp__t3-code__t3_thread_read"],
  deny: ["mcp__trusphere__tickets_delete"],
};

describe("botToolHardNo", () => {
  const everything = { mcpServers: ["bamboohr", "trusphere", "stripe"], allow: ["*"], deny: [] };

  it.each([
    "mcp__bamboohr__get_employee",
    "mcp__BambooHR__listTimeOff",
    "mcp__trusphere__hiring_list_jobs",
    "mcp__ops__run_payroll",
    "mcp__ops__getSalaryBands",
    "mcp__stripe__create_payment_intent",
    "mcp__stripe__payments_create",
    "mcp__billing__pay-invoice",
    "mcp__expensify__approveExpense",
    "mcp__docusign__sign_contract",
  ])("refuses %s even when every tool is allowed", (tool) => {
    assert.isTrue(botToolHardNo(tool));
    assert.isFalse(botToolAllowed(everything, tool));
  });

  it.each([
    "mcp__trusphere__tickets_get",
    "mcp__trusphere__assets_transfer",
    "mcp__trusphere__erp_get_customer_order",
    "mcp__stripe__list_payments",
    "mcp__t3-code__t3_bot_list",
    "Bash",
  ])("leaves %s to the bot's policy", (tool) => {
    assert.isFalse(botToolHardNo(tool));
    assert.isTrue(botToolAllowed(everything, tool));
  });

  it("is not lifted by naming the tool in allow", () => {
    const tool = "mcp__bamboohr__get_employee";
    assert.isFalse(botToolAllowed({ mcpServers: ["bamboohr"], allow: [tool], deny: [] }, tool));
  });
});

describe("botToolAllowed", () => {
  it("denies a tool no allow glob matches, so new tools start denied", () => {
    assert.isFalse(botToolAllowed(policy, "Bash"));
    assert.isFalse(botToolAllowed(policy, "mcp__trusphere__people_list"));
  });

  it("allows a tool an allow glob matches", () => {
    assert.isTrue(botToolAllowed(policy, "Read"));
    assert.isTrue(botToolAllowed(policy, "mcp__trusphere__tickets_get"));
  });

  it("lets a deny glob win over an allow glob", () => {
    assert.isFalse(botToolAllowed(policy, "mcp__trusphere__tickets_delete"));
  });

  it("matches the whole name, not a prefix", () => {
    assert.isFalse(botToolAllowed(policy, "ReadNotebook"));
  });

  it("never allows tools that spawn work outside the bot thread", () => {
    const everything = { mcpServers: [], allow: ["*"], deny: [] };
    assert.isFalse(botToolAllowed(everything, "Agent"));
    assert.isFalse(botToolAllowed(everything, "Task"));
    assert.isFalse(botToolAllowed(everything, "mcp__t3-code__t3_thread_launch"));
    assert.isFalse(botToolAllowed(everything, "mcp__t3-code__schedule_task"));
    assert.isFalse(botToolAllowed(everything, "mcp__t3-code__t3_bot_kill_switch"));
    assert.isTrue(botToolAllowed(everything, "Write"));
  });

  it("runs delegate_task only when the owner allows it, since its helper inherits the fence", () => {
    const delegate = "mcp__t3-code__delegate_task";
    assert.isFalse(botToolAllowed(policy, delegate));
    assert.isTrue(botToolAllowed({ mcpServers: [], allow: [delegate], deny: [] }, delegate));
    assert.isTrue(
      botToolAllowed({ mcpServers: [], allow: ["mcp__t3-code__*"], deny: [] }, delegate),
    );
    assert.isFalse(
      botToolAllowed({ mcpServers: [], allow: ["mcp__t3-code__*"], deny: [delegate] }, delegate),
    );
  });

  it("treats glob metacharacters other than * literally", () => {
    const dotted = { mcpServers: [], allow: ["a.b"], deny: [] };
    assert.isTrue(botToolAllowed(dotted, "a.b"));
    assert.isFalse(botToolAllowed(dotted, "axb"));
  });

  it("lets every bot message its owner unless a deny glob matches", () => {
    assert.isTrue(botToolAllowed(policy, BOT_MESSAGE_OWNER_TOOL));
    // Asking only shows the owner a secret card, so every bot may, unless denied.
    assert.isTrue(botToolAllowed(policy, BOT_REQUEST_SECRET_TOOL));
    assert.isFalse(
      botToolAllowed({ ...policy, deny: ["mcp__t3-code__*"] }, BOT_REQUEST_SECRET_TOOL),
    );
    assert.isFalse(
      botToolAllowed({ ...policy, deny: ["mcp__t3-code__*"] }, BOT_MESSAGE_OWNER_TOOL),
    );
  });
});

describe("botMcpServerAllowed", () => {
  it("attaches only the policy's servers", () => {
    assert.isTrue(botMcpServerAllowed(policy, "trusphere"));
    assert.isFalse(botMcpServerAllowed(policy, "github"));
  });
});

describe("Claude options for a bot", () => {
  it("offers only the built-in tools the policy allows", () => {
    assert.deepStrictEqual(botBuiltInTools(policy, ["Bash", "Read", "Grep", "Agent", "Write"]), [
      "Read",
      "Grep",
    ]);
  });

  it("drops whole MCP servers and exact denied tools from the model's context", () => {
    const disallowed = claudeDisallowedToolsForBot(policy, ["trusphere", "github", "t3-code"]);
    assert.include(disallowed, "mcp__github");
    assert.include(disallowed, "mcp__trusphere__tickets_delete");
    assert.notInclude(disallowed, "mcp__trusphere");
    assert.notInclude(disallowed, "mcp__t3-code");
  });
});

describe("bot skills", () => {
  it("lets every bot propose a skill, since a proposal waits for the owner", () => {
    assert.isTrue(botToolAllowed({ mcpServers: [], allow: [], deny: [] }, BOT_SKILL_PROPOSE_TOOL));
  });

  it("runs only the bot's own loaded skills through the Skill tool", () => {
    const names = ["weekly-report"];
    assert.isTrue(botSkillInvocationAllowed(names, { skill: "bot-skills:weekly-report" }));
    assert.isTrue(botSkillInvocationAllowed(names, { skill: "weekly-report" }));
    assert.isFalse(botSkillInvocationAllowed(names, { skill: "bot-skills:other" }));
    assert.isFalse(botSkillInvocationAllowed(names, { skill: "init" }));
    assert.isFalse(botSkillInvocationAllowed(names, {}));
  });
});
