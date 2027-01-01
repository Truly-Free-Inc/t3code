/**
 * Loop guards for routine event triggers (docs/bots.md, "Routines and operations"): a routine
 * never runs for its bot's own message or another bot's unless it allows bots, a bot-to-bot
 * chain stops after three hops, and an identical trigger within two minutes runs once.
 */

const MAX_BOT_HOPS = 3;
const REPEAT_WINDOW_MS = 120_000;

export type LoopGuardReason = "own_message" | "bot_message" | "max_hops" | "repeat";

export interface TriggerAuthor {
  /** Posted by the routine's own bot (its Slack app, its mailbox, a T3 routine output). */
  readonly authorIsSelf: boolean;
  /** Posted by any bot or automation. */
  readonly authorIsBot: boolean;
  /** Bot-to-bot hops behind this message: 0 for a person, else the poster's count plus one. */
  readonly hops: number;
}

export function checkLoopGuard(
  author: TriggerAuthor,
  routine: { readonly allowBots: boolean },
): LoopGuardReason | null {
  if (author.hops >= MAX_BOT_HOPS) return "max_hops";
  if (routine.allowBots) return null;
  if (author.authorIsSelf) return "own_message";
  if (author.authorIsBot) return "bot_message";
  return null;
}

/** Hops for a message: a person's starts the chain; a bot's continues it. */
export function hopsOf(input: { readonly authorIsBot: boolean; readonly marked?: number }) {
  if (input.marked !== undefined) return input.marked;
  return input.authorIsBot ? 1 : 0;
}

const HOP_MARKER = /<!--\s*t3-routine hops=(\d+)\s*-->/u;

/** Hidden in what a routine posts, so a routine woken by it knows how deep the chain is. */
export function formatHopMarker(hops: number): string {
  return `<!-- t3-routine hops=${hops} -->`;
}

export function parseHopMarker(text: string): number | undefined {
  const match = HOP_MARKER.exec(text);
  return match === null ? undefined : Number(match[1]);
}

/** Who saw what lately, per routine. In memory: a restart forgets at most two minutes. */
export class RecentTriggers {
  private readonly seen = new Map<string, number>();

  forget(taskId: string, fingerprint: string) {
    this.seen.delete(`${taskId}\u0000${fingerprint}`);
  }

  admit(taskId: string, fingerprint: string, nowMs: number): boolean {
    for (const [key, at] of this.seen) if (nowMs - at >= REPEAT_WINDOW_MS) this.seen.delete(key);
    const key = `${taskId}\u0000${fingerprint}`;
    if (this.seen.has(key)) return false;
    this.seen.set(key, nowMs);
    return true;
  }
}
