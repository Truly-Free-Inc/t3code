import type { BotToolPolicy } from "@t3tools/contracts";

/** The name T3's own MCP server has in every provider session. */
export const T3_MCP_SERVER_NAME = "t3-code";

/**
 * Tools that start work outside the bot's thread, or answer its approvals, never run for a bot:
 * that work would escape both the tool policy and the asker's Yes/No. `delegate_task` is not
 * here: its helper inherits the bot's fence (see OrchestratorMcpService.delegateTask).
 */
const NEVER_FOR_BOTS = new Set([
  "Agent",
  "Task",
  "TaskCreate",
  "Workflow",
  "CronCreate",
  "ScheduleWakeup",
  "RemoteTrigger",
  "SendMessage",
  ...[
    "t3_thread_launch",
    "t3_thread_send",
    "t3_thread_send_attachments",
    "t3_thread_transfer",
    "t3_thread_handoff",
    "t3_queue",
    "t3_worktree_handoff",
    "t3_mcp_server_update",
    "t3_environment_link",
    "t3_pending_request",
    "create_threads",
    "schedule_task",
    "run_scheduled_task_now",
  ].map((tool) => mcpToolName(T3_MCP_SERVER_NAME, tool)),
]);

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** Every bot may propose a skill: a proposal changes nothing until the bot's owner accepts it. */
export const BOT_SKILL_PROPOSE_TOOL = mcpToolName(T3_MCP_SERVER_NAME, "t3_bot_skill_propose");

/** Every bot may write to its owner's main chat with it, unless its policy denies that. */
export const BOT_MESSAGE_OWNER_TOOL = mcpToolName(T3_MCP_SERVER_NAME, "t3_bot_message_owner");

/** The plugin name a bot's skills load under; Claude names them `bot-skills:<name>`. */
export const BOT_SKILLS_PLUGIN = "bot-skills";

/** The Skill tool runs only the bot's own accepted skills this turn loaded, never another. */
export function botSkillInvocationAllowed(
  names: ReadonlyArray<string>,
  input: Readonly<Record<string, unknown>>,
): boolean {
  const requested = input["skill"];
  if (typeof requested !== "string") return false;
  const name = requested.startsWith(`${BOT_SKILLS_PLUGIN}:`)
    ? requested.slice(BOT_SKILLS_PLUGIN.length + 1)
    : requested;
  return names.includes(name);
}

const globCache = new Map<string, RegExp>();
function globMatches(glob: string, name: string): boolean {
  let pattern = globCache.get(glob);
  if (pattern === undefined) {
    const source = glob
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    pattern = new RegExp(`^${source}$`);
    globCache.set(glob, pattern);
  }
  return pattern.test(name);
}

/** A tool runs only when an allow glob matches it and no deny glob does. */
export function botToolAllowed(policy: BotToolPolicy, toolName: string): boolean {
  if (NEVER_FOR_BOTS.has(toolName)) return false;
  if (toolName === BOT_SKILL_PROPOSE_TOOL) return true;
  if (policy.deny.some((glob) => globMatches(glob, toolName))) return false;
  if (toolName === BOT_MESSAGE_OWNER_TOOL) return true;
  return policy.allow.some((glob) => globMatches(glob, toolName));
}

export function botMcpServerAllowed(policy: BotToolPolicy, server: string): boolean {
  return server === T3_MCP_SERVER_NAME || policy.mcpServers.includes(server);
}

/** The built-in tools a bot's session is offered at all. */
export function botBuiltInTools(
  policy: BotToolPolicy,
  builtIns: ReadonlyArray<string>,
): Array<string> {
  return builtIns.filter((tool) => botToolAllowed(policy, tool));
}

/**
 * Claude deny rules remove tools from the model's context. Whole servers outside the policy, exact
 * denied names and `mcp__<server>__*` can be written as rules; other globs are refused when called.
 */
export function claudeDisallowedToolsForBot(
  policy: BotToolPolicy,
  mcpServers: ReadonlyArray<string>,
): Array<string> {
  const servers = mcpServers
    .filter((server) => !botMcpServerAllowed(policy, server))
    .map((server) => `mcp__${server}`);
  const exact = [...policy.deny, ...NEVER_FOR_BOTS].filter(
    (name) => /^mcp__[^*]+$/.test(name) || /^mcp__[^*]+?__\*$/.test(name),
  );
  return Array.from(new Set([...servers, ...exact]));
}
