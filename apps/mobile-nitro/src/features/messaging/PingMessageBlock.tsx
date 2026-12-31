import { messagePreviewLinks } from "@t3tools/client-runtime/state/ping-content";
import { pingGroupHighlights } from "@t3tools/client-runtime/state/ping-mentions";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import { parseQuotedReply } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import { messageMarkdown } from "@t3tools/client-runtime/state/team-relay-messaging-formatting";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingEmoji } from "@t3tools/contracts/pingAdmin";
import type {
  TeamRelayAttachment,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
} from "@t3tools/contracts/teamRelayChat";
import type { PingKeywordMatcher } from "@t3tools/shared/pingKeywords";
import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { PingAvatar, type PingAvatarFace } from "./PingAvatar.tsx";
import { PingEmojiGlyphView, PingMessageCustomEmojiRow } from "./PingCustomEmoji.tsx";
import { PingLinkPreviewsView, type NitroLinkPreviewSource } from "./PingLinkPreviewsView.tsx";
import { matchedPingKeywords } from "./pingRound3.logic.ts";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "✅"] as const;

/** Other people write these links, so only web, mail and phone ones open. */
function openMessageLink(url: string) {
  if (/^(?:https?|mailto|tel):/i.test(url)) openUrl(url);
}

/**
 * Renders one Ping message row in a conversation or thread, with optional Ping 0.5.0
 * enhancements (group mention highlighting, custom emoji, pin/unpin, follow/unfollow thread,
 * rich attachment actions, and bot message buttons) gated strictly by their flags.
 */
export function PingMessageBlock(props: {
  readonly environmentId: EnvironmentId;
  readonly message: TeamRelayChatMessage;
  readonly overview: TeamRelayChatOverview;
  readonly avatar: PingAvatarFace;
  readonly startsRun: boolean;
  readonly replies: number;
  readonly saved: boolean;
  readonly pinned: boolean;
  readonly canReact: boolean;
  readonly canThread: boolean;
  readonly canForward: boolean;
  readonly readOnly: boolean;
  readonly mentionsEnabled: boolean;
  readonly emojiEnabled: boolean;
  readonly emojiCatalog: ReadonlyMap<string, PingEmoji>;
  readonly filesEnabled: boolean;
  readonly canPin: boolean;
  readonly showAttachmentPreviews: boolean;
  readonly threadFollow?:
    | { readonly following: boolean; readonly onToggle: () => void }
    | undefined;
  readonly buttonsEnabled: boolean;
  readonly onPickButton?: ((buttonId: string) => void) | undefined;
  readonly linkPreviews?: NitroLinkPreviewSource | undefined;
  readonly canHideLinkPreviews?: boolean;
  readonly confidential?: boolean;
  readonly keywordMatcher?: PingKeywordMatcher | null | undefined;
  readonly onRemind?: (() => void) | undefined;
  readonly onTogglePin?: ((pinned: boolean) => void) | undefined;
  readonly onOpenAttachment?: ((attachment: TeamRelayAttachment) => void) | undefined;
  readonly onOpenThread: () => void;
  readonly onQuoteReply: () => void;
  readonly onForward: () => void;
  readonly onCopyText: () => void;
  readonly onCopyLink: () => void;
  readonly onReact: (emoji: string) => void;
  readonly onToggleSave: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onMarkUnread: () => void;
  readonly onAnswer: (decision: "accept" | "decline") => void;
}) {
  const { message, overview, emojiCatalog } = props;
  const m = useMessages();
  const theme = useTheme();
  const mine = message.author === overview.me;
  const isSelf =
    mine ||
    overview.people.some(
      (person) => person.pubkey === message.author && person.sameAs === overview.me,
    );
  const groupHighlights = props.mentionsEnabled ? pingGroupHighlights(message, overview) : [];
  const groupMentionsMe = groupHighlights.some((entry) => entry.self);
  const quoted = parseQuotedReply(message.content);
  const body = quoted === null ? message.content : quoted.body;
  const matchedKeywords =
    !props.confidential && !isSelf && props.keywordMatcher?.matches(message.content)
      ? matchedPingKeywords(body, props.keywordMatcher)
      : [];
  const mentionsMe =
    matchedKeywords.length > 0 ||
    message.mentions?.includes(overview.me) === true ||
    groupMentionsMe;

  const tags = [
    ...(message.edited ? [m(msg({ context: "label on a message that was changed" })`edited`)] : []),
    ...(message.sentByAgent
      ? [
          m(
            msg({
              context: "label on a chat message an AI agent sent for a person",
            })`sent by agent`,
          ),
        ]
      : []),
    ...(props.pinned ? [m(msg("Pinned"))] : []),
    ...(props.saved ? [m(msg("Saved"))] : []),
  ];

  const customReactionChoices = props.emojiEnabled
    ? [...emojiCatalog.keys()].slice(0, 6).map((name) => `:${name}:`)
    : [];

  const menuItems = (): ReadonlyArray<MenuEntry> => [
    ...(props.canReact
      ? [
          {
            id: "react-group",
            title: m(msg("React")),
            children: [...QUICK_REACTIONS, ...customReactionChoices].map((emoji) => ({
              id: `react:${emoji}`,
              title: emoji,
            })),
          },
        ]
      : []),
    ...(!props.readOnly ? [{ id: "reply", title: m(msg("Reply")) }] : []),
    ...(props.canThread ? [{ id: "thread", title: m(msg("Reply in thread")) }] : []),
    ...(props.threadFollow
      ? [
          {
            id: "follow-thread",
            title: props.threadFollow.following
              ? m(msg("Unfollow thread"))
              : m(msg("Follow thread")),
          },
        ]
      : []),
    ...(props.filesEnabled && props.canPin && props.onTogglePin
      ? [
          {
            id: "pin",
            title: props.pinned ? m(msg("Unpin message")) : m(msg("Pin message")),
          },
        ]
      : []),
    ...(props.canForward ? [{ id: "forward", title: m(msg("Forward")) }] : []),
    ...(message.content.trim().length > 0 ? [{ id: "copy", title: m(msg("Copy text")) }] : []),
    { id: "copy-link", title: m(msg("Copy link")) },
    { id: "save", title: props.saved ? m(msg("Remove from saved")) : m(msg("Save message")) },
    ...(props.onRemind ? [{ id: "remind", title: m(msg("Remind me")) }] : []),
    ...(props.canHideLinkPreviews &&
    props.linkPreviews?.onHide &&
    messagePreviewLinks(message).length > 0
      ? [
          {
            id: "toggle-link-previews",
            title: message.linkPreviewsHidden
              ? m(msg("Show link previews"))
              : m(msg("Hide link previews")),
          },
        ]
      : []),
    { id: "unread", title: m(msg("Mark unread")) },
    ...(mine && props.canReact
      ? [
          { id: "edit", title: m(msg("Edit")) },
          { id: "delete", title: m(msg("Delete")), destructive: true },
        ]
      : []),
  ];

  const handleMenu = (id: string) => {
    if (id.startsWith("react:")) return props.onReact(id.slice("react:".length));
    if (id === "reply") return props.onQuoteReply();
    if (id === "thread") return props.onOpenThread();
    if (id === "follow-thread") return props.threadFollow?.onToggle();
    if (id === "pin") return props.onTogglePin?.(!props.pinned);
    if (id === "forward") return props.onForward();
    if (id === "copy") return props.onCopyText();
    if (id === "copy-link") return props.onCopyLink();
    if (id === "save") return props.onToggleSave();
    if (id === "remind") return props.onRemind?.();
    if (id === "toggle-link-previews") {
      return props.linkPreviews?.onHide?.(message, message.linkPreviewsHidden !== true);
    }
    if (id === "unread") return props.onMarkUnread();
    if (id === "edit") return props.onEdit();
    if (id === "delete") return props.onDelete();
  };

  return (
    <ContextMenu items={menuItems} onSelect={handleMenu}>
      <View
        layout={{
          flexDirection: "row",
          gap: 10,
          paddingTop: props.startsRun ? 8 : 2,
          paddingBottom: 2,
          paddingLeft: 8,
          paddingRight: 8,
        }}
        style={mentionsMe ? { background: theme.subtle, cornerRadius: 12 } : undefined}
      >
        <View layout={{ width: 36 }}>
          {props.startsRun ? <PingAvatar avatar={props.avatar} size={36} /> : null}
        </View>
        <View layout={{ flex: 1, gap: 4 }}>
          <View layout={{ gap: 2 }}>
            {props.startsRun ? (
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {[displayName(message.author, overview.people), ...tags].join(" · ")}
              </Text>
            ) : null}
            {quoted === null ? null : (
              <View
                layout={{
                  gap: 2,
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 6,
                  paddingBottom: 6,
                }}
                style={{ background: theme.subtle, cornerRadius: 8 }}
              >
                <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                  {quoted.author}
                </Text>
                <Text fontSize={12} color={theme.muted} numberOfLines={2}>
                  {quoted.excerpt}
                </Text>
              </View>
            )}
            {body.length > 0 ? (
              <Markdown
                variant="chatMessage"
                text={messageMarkdown(body)}
                onLinkPress={openMessageLink}
              />
            ) : null}
            {props.emojiEnabled && emojiCatalog.size > 0 && body.includes(":") ? (
              <PingMessageCustomEmojiRow
                environmentId={props.environmentId}
                text={body}
                catalog={emojiCatalog}
              />
            ) : null}
            {props.linkPreviews ? (
              <PingLinkPreviewsView
                message={message}
                canHide={props.canHideLinkPreviews === true}
                source={props.linkPreviews}
              />
            ) : null}
            {groupHighlights.length > 0 || matchedKeywords.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                {groupHighlights.map((highlight) => (
                  <View
                    key={highlight.handle}
                    layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                    style={{
                      background: highlight.self ? theme.warningBackground : theme.subtle,
                      cornerRadius: 6,
                    }}
                  >
                    <Text
                      fontSize={12}
                      fontWeight="semibold"
                      color={highlight.self ? theme.warningForeground : theme.secondary}
                    >
                      {`@${highlight.handle}`}
                    </Text>
                  </View>
                ))}
                {matchedKeywords.map((word) => (
                  <View
                    key={`kw:${word.toLowerCase()}`}
                    layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                    style={{
                      background: theme.warningBackground,
                      cornerRadius: 6,
                    }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.warningForeground}>
                      {word}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
            {message.attachments.map((attachment) =>
              props.filesEnabled && props.onOpenAttachment && props.showAttachmentPreviews ? (
                <Pressable
                  key={attachment.sha256}
                  onPress={() => props.onOpenAttachment?.(attachment)}
                  layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                  style={{ background: theme.groupedCard, cornerRadius: 8 }}
                >
                  <Text fontSize={14} color={theme.primary} numberOfLines={1}>
                    {`📎 ${attachment.name}`}
                  </Text>
                </Pressable>
              ) : (
                <Text key={attachment.sha256} fontSize={14} color={theme.secondary}>
                  {`📎 ${attachment.name}`}
                </Text>
              ),
            )}
            {message.reactions && message.reactions.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                {message.reactions.map((reaction) => (
                  <Pressable
                    key={reaction.emoji}
                    disabled={!props.canReact}
                    onPress={() => props.onReact(reaction.emoji)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                    }}
                    style={{
                      background:
                        reaction.myEventId !== undefined ? theme.subtle : theme.groupedCard,
                      cornerRadius: 12,
                    }}
                  >
                    {props.emojiEnabled ? (
                      <PingEmojiGlyphView
                        environmentId={props.environmentId}
                        text={reaction.emoji}
                        catalog={emojiCatalog}
                        size={16}
                      />
                    ) : (
                      <Text fontSize={13} color={theme.secondary}>
                        {reaction.emoji}
                      </Text>
                    )}
                    <Text fontSize={12} color={theme.secondary}>
                      {String(reaction.count)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {!props.startsRun && tags.length > 0 ? (
              <Text fontSize={12} color={theme.muted}>
                {tags.join(" · ")}
              </Text>
            ) : null}
          </View>
          {props.buttonsEnabled &&
          message.buttons &&
          message.buttons.length > 0 &&
          props.onPickButton ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
              {message.buttons.map((button) => (
                <View key={button.id} layout={{ gap: 2 }}>
                  <Button
                    compact
                    label={button.label}
                    disabled={props.readOnly}
                    onPress={() => props.onPickButton?.(button.id)}
                  />
                  {button.chosenBy && button.chosenBy.length > 0 ? (
                    <Text fontSize={11} color={theme.muted} numberOfLines={2}>
                      {m(
                        msg`Chosen by ${{
                          names: button.chosenBy
                            .map((key) => displayName(key, overview.people))
                            .join(", "),
                        }}`,
                      )}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
          {message.approval?.askers.includes(overview.me) === true ? (
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Button
                compact
                tone="primary"
                label={m(msg("Approve"))}
                onPress={() => props.onAnswer("accept")}
              />
              <Button compact label={m(msg("Decline"))} onPress={() => props.onAnswer("decline")} />
            </View>
          ) : null}
          {props.replies > 0 ? (
            <Pressable onPress={props.onOpenThread}>
              <Text fontSize={14} color={theme.primary}>
                {m(
                  msg`${plural(
                    { count: props.replies },
                    {
                      one: part`${{ count: props.replies }} reply`,
                      other: part`${{ count: props.replies }} replies`,
                    },
                  )}`,
                )}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </ContextMenu>
  );
}
