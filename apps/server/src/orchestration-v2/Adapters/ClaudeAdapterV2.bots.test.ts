import { assert, describe, it } from "@effect/vitest";
import {
  ClaudeSettings,
  EnvironmentId,
  type ModelSelection,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Schema from "effect/Schema";

import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";

const defaultClaudeSettings = Schema.decodeSync(ClaudeSettings)({});

const modelSelection = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-haiku-4-5",
} satisfies ModelSelection;

const bot = {
  toolPolicy: {
    mcpServers: ["tracker"],
    allow: ["Read", "Grep", "Bash", "mcp__t3-code__t3_thread_read", "mcp__tracker__*"],
    deny: ["mcp__tracker__delete_item"],
  },
  instructions: "You are the release bot. Answer in one paragraph.",
};

const botRuntimePolicy = (runtimeMode: "approval-required" | "full-access") =>
  ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: "/workspace",
    bot,
  });

const mcpSession: McpProviderSession.McpProviderSessionConfig = {
  environmentId: EnvironmentId.make("environment-bot"),
  threadId: ThreadId.make("thread:bot"),
  providerSessionId: "mcp-session-bot",
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer bot-token",
  browserToolsAvailable: false,
};

describe("Claude turns for a bot", () => {
  it("asks before writes and offers only the built-in tools the policy allows", () => {
    const policy = ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
      botRuntimePolicy("full-access"),
    );
    assert.strictEqual(policy.permissionMode, "default");
    assert.isTrue(policy.installPermissionCallback);
    assert.isUndefined(policy.allowDangerouslySkipPermissions);
    assert.isUndefined(policy.allowedTools);
    assert.sameMembers([...(policy.tools as ReadonlyArray<string>)], ["Read", "Grep", "Bash"]);
  });

  it("never pre-approves T3 tools a bot calls, and drops denied MCP tools from context", () => {
    const overrides = ClaudeAdapterV2.claudeMcpQueryOverrides({
      mcpSession,
      readOnlySandbox: false,
      bot: bot.toolPolicy,
    });
    assert.notInclude(overrides.allowedTools ?? [], "mcp__t3-code__*");
    for (const tool of overrides.allowedTools ?? []) {
      assert.strictEqual(tool, "mcp__t3-code__t3_thread_read");
    }
    assert.include(overrides.disallowedTools ?? [], "mcp__tracker__delete_item");
    assert.include(overrides.disallowedTools ?? [], "mcp__t3-code__t3_thread_launch");
  });

  it("ignores the user's launch arguments and settings files, and adds the bot's instructions", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection,
      nativeThreadId: "bot-thread",
      resume: false,
      cwd: "/workspace",
      permissionMode: "default",
      disallowedTools: ["mcp__tracker__delete_item"],
      settings: {
        ...defaultClaudeSettings,
        launchArgs: "--dangerously-skip-permissions --allowedTools Bash",
      },
      bot: { instructions: bot.instructions },
    });
    assert.strictEqual(options.permissionMode, "default");
    assert.deepStrictEqual(options.settingSources, []);
    assert.isTrue(options.strictMcpConfig);
    assert.isUndefined(options.extraArgs?.["allowedTools"]);
    assert.isUndefined(options.extraArgs?.["dangerously-skip-permissions"]);
    assert.deepStrictEqual(options.disallowedTools, ["mcp__tracker__delete_item"]);
    const append = (options.systemPrompt as { readonly append: string }).append;
    assert.include(append, bot.instructions);
  });

  it("opens a new query when the bot's rules change", () => {
    const before = ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(
      ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
        botRuntimePolicy("approval-required"),
      ),
      {},
    );
    const after = ClaudeAdapterV2.claudeEffectiveQueryPolicyKey(
      ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
        ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          ...botRuntimePolicy("approval-required"),
          bot: { ...bot, instructions: "Answer in French." },
        }),
      ),
      {},
    );
    assert.notStrictEqual(before, after);
  });

  it("offers no built-in tools at all when the policy allows none", () => {
    const policy = ClaudeAdapterV2.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...botRuntimePolicy("approval-required"),
        bot: { ...bot, toolPolicy: { mcpServers: [], allow: [], deny: [] } },
      }),
    );
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection,
      nativeThreadId: "bot-thread-empty",
      resume: false,
      cwd: "/workspace",
      permissionMode: policy.permissionMode,
      ...(policy.tools === undefined ? {} : { tools: policy.tools }),
      bot: { instructions: "" },
    });
    assert.deepStrictEqual(options.tools, []);
  });
});
