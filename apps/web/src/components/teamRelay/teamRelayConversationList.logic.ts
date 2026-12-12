import type { unreadOf } from "./teamRelayChat.logic";

type Unread = ReturnType<typeof unreadOf>;

export interface ConversationBadge {
  /** Unread anything: the row's label goes bold. */
  readonly bold: boolean;
  /** A count pill, only for mentions and for unread direct messages. */
  readonly pill: { readonly kind: "mention" | "direct"; readonly value: number } | null;
}

/**
 * Slack's sidebar convention: an unread channel is bold with no count, mentions get a count,
 * and a DM counts every unread message because each one is addressed to you.
 */
export function conversationBadge(unread: Unread, direct: boolean): ConversationBadge {
  const bold = unread.count > 0 || unread.mentions > 0 || unread.dot;
  if (unread.mentions > 0) return { bold, pill: { kind: "mention", value: unread.mentions } };
  if (direct && unread.count > 0) return { bold, pill: { kind: "direct", value: unread.count } };
  return { bold, pill: null };
}
