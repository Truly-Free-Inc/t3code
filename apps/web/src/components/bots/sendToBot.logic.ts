import {
  teamRelayBotState,
  type Bot,
  type BotId,
  type EnvironmentId,
  type TeamRelayBot,
} from "@t3tools/contracts";

/** Longest handoff text a bot is sent; a longer one is refused, never cut. */
export const BOT_HANDOFF_MAX_TEXT_LENGTH = 16_000;

/** Where handed-off text came from. Every field is shown to the bot as plain text. */
export interface BotHandoffSource {
  /** The app area, such as `Work`. */
  readonly area: string;
  /** The module inside it, such as `Tickets`. */
  readonly module: string;
  /** The item's human key, such as `#1234`. */
  readonly itemRef: string;
  readonly title: string;
  /** The part of the item the text came from, such as `Description`. */
  readonly section: string;
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
}

export interface BotHandoff {
  readonly source: BotHandoffSource;
  /** The exact selected text, or null when the whole item is handed off as `itemText`. */
  readonly selectedText: string | null;
  readonly itemText?: string;
}

export type BotTargetIneligibleReason =
  | "bot-disabled"
  | "no-permission"
  | "relay-bot-disabled"
  | "relay-bot-pending"
  | "relay-personal-not-yours"
  | "relay-personal-elsewhere"
  | "relay-no-permission";

interface BotTargetBase {
  /** Stable across renames and unique even when two bots share a name. */
  readonly id: string;
  readonly name: string;
  readonly botKind: "personal" | "team";
  /** Tells same-named bots apart: this app's server it runs on, or its relay owner and host. */
  readonly detail:
    | { readonly server: string }
    | { readonly owner: string | null; readonly mine: boolean; readonly host: string };
  readonly environmentId: EnvironmentId;
  readonly ineligible: BotTargetIneligibleReason | null;
}

export type BotTarget =
  | (BotTargetBase & { readonly kind: "local"; readonly botId: BotId })
  | (BotTargetBase & { readonly kind: "relay"; readonly pubkey: string });

export interface LocalBotGroup {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly canMessage: boolean;
  readonly bots: ReadonlyArray<Bot>;
}

export interface RelayBotGroup {
  readonly environmentId: EnvironmentId;
  readonly canMessage: boolean;
  readonly myPersonId: string | null;
  readonly bots: ReadonlyArray<TeamRelayBot>;
  /** A readable owner for `ownerId`, or null when unknown. */
  readonly ownerName: (ownerId: string) => string | null;
}

export const localBotTargetId = (environmentId: EnvironmentId, botId: BotId) =>
  `local:${environmentId}:${botId}`;
export const relayBotTargetId = (environmentId: EnvironmentId, pubkey: string) =>
  `relay:${environmentId}:${pubkey}`;

function relayIneligible(
  bot: TeamRelayBot,
  group: RelayBotGroup,
): BotTargetIneligibleReason | null {
  const state = teamRelayBotState(bot);
  if (state === "disabled") return "relay-bot-disabled";
  if (state === "pending") return "relay-bot-pending";
  if (bot.kind === "personal") {
    return bot.ownerId === group.myPersonId
      ? "relay-personal-elsewhere"
      : "relay-personal-not-yours";
  }
  return group.canMessage ? null : "relay-no-permission";
}

/**
 * Every bot the person can see, each with why it can't take a handoff (null when it can).
 * Bots of this app are sent to directly; org team bots go over Messaging. A relay entry that is
 * one of the person's own bots already listed here is left out so it isn't offered twice.
 */
export function buildBotTargets(
  local: ReadonlyArray<LocalBotGroup>,
  relay: RelayBotGroup | null,
): ReadonlyArray<BotTarget> {
  const targets: BotTarget[] = [];
  const localIds = new Set<string>();
  for (const group of local) {
    for (const bot of group.bots) {
      localIds.add(bot.id);
      targets.push({
        kind: "local",
        id: localBotTargetId(group.environmentId, bot.id),
        environmentId: group.environmentId,
        botId: bot.id,
        name: bot.name,
        botKind: bot.kind,
        detail: { server: group.label },
        ineligible: !bot.enabled ? "bot-disabled" : group.canMessage ? null : "no-permission",
      });
    }
  }
  if (relay !== null) {
    for (const bot of relay.bots) {
      if (bot.ownerId === relay.myPersonId && localIds.has(bot.id)) continue;
      const owner =
        bot.ownerId === relay.myPersonId ? null : (relay.ownerName(bot.ownerId) ?? null);
      targets.push({
        kind: "relay",
        id: relayBotTargetId(relay.environmentId, bot.pubkey),
        environmentId: relay.environmentId,
        pubkey: bot.pubkey,
        name: bot.name,
        botKind: bot.kind,
        detail: { owner, mine: bot.ownerId === relay.myPersonId, host: bot.host.slice(0, 8) },
        ineligible: relayIneligible(bot, relay),
      });
    }
  }
  return targets.toSorted(
    (left, right) =>
      Number(left.ineligible !== null) - Number(right.ineligible !== null) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
}

/** Names that more than one listed bot uses; those rows must show their detail prominently. */
export function duplicateBotNames(targets: ReadonlyArray<BotTarget>): ReadonlySet<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const target of targets) {
    const key = target.name.trim().toLowerCase();
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return duplicates;
}

function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

export type HandoffTextResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: "empty" }
  | { readonly ok: false; readonly reason: "too-long"; readonly length: number };

/**
 * The message a bot receives: the person's note, where the text came from, and the text itself in
 * a fence no line of it can close, so it arrives verbatim. The bot may not reach the source, so
 * the text is the content, not a pointer to it.
 */
export function formatBotHandoff(handoff: BotHandoff, note: string): HandoffTextResult {
  const body = handoff.selectedText ?? handoff.itemText ?? "";
  if (body.trim() === "") return { ok: false, reason: "empty" };
  const { source } = handoff;
  const fence = fenceFor(body);
  const lines = [
    ...(note.trim() === "" ? [] : [note.trim(), ""]),
    `Handed off from ${source.area} · ${source.module} ${source.itemRef}: ${source.title}`,
    `Section: ${source.section}`,
    ...source.links.map((link) => `${link.label}: ${link.url}`),
    "You may not have access to this source; the content is quoted in full below.",
    "",
    handoff.selectedText !== null ? "Selected text (verbatim):" : "The item (verbatim):",
    `${fence}text`,
    body,
    fence,
  ];
  const text = lines.join("\n");
  return text.length > BOT_HANDOFF_MAX_TEXT_LENGTH
    ? { ok: false, reason: "too-long", length: text.length }
    : { ok: true, text };
}

/** What to do with a draft already in the bot's new-conversation composer. */
export type DraftChoice = "keep-separate" | "send-draft-first" | "add-to-draft";

export interface HandoffPlan {
  /** Text to send now, or null when nothing is sent. */
  readonly send: string | null;
  /** The composer draft afterwards. Never shorter than the draft before. */
  readonly draft: string;
}

export function planHandoff(draft: string, handoffText: string, choice: DraftChoice): HandoffPlan {
  const hasDraft = draft.trim() !== "";
  switch (choice) {
    case "keep-separate":
      return { send: handoffText, draft };
    case "send-draft-first":
      return { send: hasDraft ? `${draft.trimEnd()}\n\n${handoffText}` : handoffText, draft };
    case "add-to-draft":
      return { send: null, draft: hasDraft ? `${draft.trimEnd()}\n\n${handoffText}` : handoffText };
  }
}
