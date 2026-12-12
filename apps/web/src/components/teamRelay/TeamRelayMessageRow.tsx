import type {
  TeamRelayAttachment,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayReaction,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  EllipsisIcon,
  EyeOffIcon,
  LinkIcon,
  MessageSquareReplyIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
} from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TeamRelayAvatar } from "./TeamRelayAvatar";
import {
  RELAY_MESSAGE_TEXT,
  TeamRelayAttachments,
  TeamRelayReactions,
  TeamRelayThreadSummary,
} from "./TeamRelayMessageParts";
import { TeamRelayReactionPicker } from "./TeamRelayReactionPicker";
import { personOf } from "./teamRelayAvatar.logic";
import {
  displayName,
  QUICK_REACTIONS,
  splitMentions,
  type TeamRelayMessageItem,
} from "./teamRelayChat.logic";

export { TeamRelayActivityRow } from "./TeamRelayMessageParts";

const RELAY_MARKDOWN = { userMessage: true, githubEmoji: true };

/** Mentions read as links on any row surface, including the mention wash. */
const MARKDOWN_CLASSES = cn(
  "min-w-0 break-words",
  RELAY_MESSAGE_TEXT,
  "[&_mark]:rounded-sm [&_mark]:bg-info/10 [&_mark]:px-0.5 [&_mark]:font-medium [&_mark]:text-info-foreground",
  "[&_pre]:max-w-3xl",
);

export interface TeamRelayMessageCapabilities {
  readonly reply: boolean;
  readonly react: boolean;
  /** Edit and remove: only the author, and never in a confidential DM or shared thread. */
  readonly edit: boolean;
  readonly pin: boolean;
  readonly markUnread: boolean;
}

export interface TeamRelayMessageHandlers {
  readonly messageLink: (message: TeamRelayChatMessage) => string;
  readonly onReply: (messageId: string, invoker: HTMLElement | null) => void;
  readonly onEdit: (message: TeamRelayChatMessage) => void;
  readonly onRemove: (message: TeamRelayChatMessage) => void;
  readonly onReact: (
    message: TeamRelayChatMessage,
    emoji: string,
    mine?: TeamRelayReaction,
  ) => void;
  readonly onPin: (message: TeamRelayChatMessage, pinned: boolean) => void;
  readonly onMarkUnread: (messageId: string) => void;
  readonly onDownload: (attachment: TeamRelayAttachment) => void;
  readonly onAnswer: (
    approval: NonNullable<TeamRelayChatMessage["approval"]>,
    decision: "accept" | "decline",
  ) => void;
  readonly onOpenThread: (groupId: string) => void;
}

export function TeamRelayMessageRow({
  item,
  overview,
  thread,
  compact = false,
  recentReplies,
  can,
  handlers,
  highlighted,
  busy,
}: {
  readonly item: TeamRelayMessageItem;
  readonly overview: TeamRelayChatOverview;
  /** A follow-up from the same author: no avatar or name, its time in the gutter on hover. */
  readonly compact?: boolean;
  readonly recentReplies?: readonly TeamRelayChatMessage[] | undefined;
  /** Shown under a thread's first message in the channel; null inside the thread itself. */
  /** The reply count and the day it is now, for a thread root; null otherwise. */
  readonly thread: { readonly count: number; readonly today: Date } | null;
  readonly can: TeamRelayMessageCapabilities;
  readonly handlers: TeamRelayMessageHandlers;
  readonly highlighted: boolean;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const message = item.message;
  const react = (emoji: string) =>
    handlers.onReact(
      message,
      emoji,
      message.reactions?.find((r) => r.emoji === emoji && r.myEventId),
    );
  const own = message.author === overview.me;
  const author = personOf(message.author, overview.people);
  const name = displayName(message.author, overview.people);
  const botThread = message.botThread;
  const canOpenBotThread =
    botThread !== undefined && overview.channels.some((c) => c.groupId === botThread);
  // The bot's host accepts only the asker's answer; everyone else sees the buttons disabled.
  const asker = message.approval?.askers.includes(overview.me) === true;
  const time = new Date(message.createdAt * 1000);
  const timeLabel = time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const mentioned = message.mentions?.includes(overview.me) && !item.removed;
  const hasMenu =
    !item.removed && (can.reply || can.react || can.pin || can.markUnread || (own && can.edit));
  const toolbar = hasMenu ? (
    <MessageToolbar
      message={message}
      own={own}
      can={can}
      busy={busy}
      handlers={handlers}
      onReact={react}
    />
  ) : null;
  const meta = (
    <>
      {message.edited && !item.removed ? (
        <span className="text-muted-foreground text-xs">{gt`(edited)`}</span>
      ) : null}
      {message.pinned && !item.removed ? (
        <PinIcon
          aria-label={gt`Pinned`}
          className="size-3 shrink-0 self-center text-muted-foreground"
        />
      ) : null}
    </>
  );

  return (
    <div
      data-message-id={message.id}
      data-relay-row
      className={cn(
        "group/message relative flex gap-2 px-3 hover:bg-accent/70 @md/pane:px-5",
        compact ? "py-0.5" : "pt-2 pb-1",
        mentioned &&
          "bg-warning/8 before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-warning hover:bg-warning/12 dark:bg-warning/10",
        highlighted && "bg-warning-surface ring-1 ring-warning/40 ring-inset",
      )}
    >
      <div className="flex w-8 shrink-0 justify-center @md/pane:w-9">
        {compact ? (
          <time
            dateTime={time.toISOString()}
            className="pt-0.5 text-2xs text-muted-foreground leading-5.5 tabular-nums opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100"
          >
            {timeLabel.replace(/\s?[AP]M$/iu, "")}
          </time>
        ) : (
          <TeamRelayAvatar
            pubkey={message.author}
            people={overview.people}
            size={36}
            className="mt-0.5 size-8 @md/pane:size-9"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {compact ? (
          <>
            <span className="sr-only">{name}</span>
            {toolbar ? (
              <div className="flex justify-end [@media(hover:hover)]:contents">{toolbar}</div>
            ) : null}
          </>
        ) : (
          <div className="flex min-w-0 items-baseline gap-2">
            <span className={cn("truncate font-bold text-foreground", RELAY_MESSAGE_TEXT)}>
              {name}
            </span>
            {author?.bot ? (
              <Badge variant="secondary" size="sm" className="self-center">
                <T context="noun, an AI bot">Bot</T>
              </Badge>
            ) : null}
            <time className="shrink-0 text-muted-foreground text-xs" dateTime={time.toISOString()}>
              {timeLabel}
            </time>
            {meta}
            {toolbar}
          </div>
        )}
        {item.removed ? (
          <p className="text-muted-foreground text-sm italic">
            {own
              ? gt`You removed this message. Others can't see it.`
              : gt`This message was removed.`}
          </p>
        ) : (
          <ChatMarkdown
            text={message.content}
            cwd={undefined}
            lineBreaks
            parseRawHtml={false}
            renderInsights={false}
            extensions={
              message.mentions?.length
                ? {
                    userMessage: true,
                    githubEmoji: true,
                    splitMentions: (text) => splitMentions(text, message.mentions, overview.people),
                  }
                : RELAY_MARKDOWN
            }
            className={MARKDOWN_CLASSES}
          />
        )}
        {compact && (message.edited || message.pinned) && !item.removed ? (
          <div className="flex items-center gap-2">{meta}</div>
        ) : null}
        {!item.removed && message.approval !== undefined ? (
          <div className="mt-1 flex gap-1">
            {(["accept", "decline"] as const).map((decision) => (
              <Button
                key={decision}
                size="xs"
                variant={decision === "accept" ? "default" : "outline"}
                disabled={busy || !asker}
                onClick={() => handlers.onAnswer(message.approval!, decision)}
              >
                {decision === "accept" ? gt`Yes` : gt`No`}
              </Button>
            ))}
          </div>
        ) : null}
        {!item.removed && canOpenBotThread ? (
          <div>
            <Button size="xs" variant="link" onClick={() => handlers.onOpenThread(botThread)}>
              <T>Open the bot's thread</T>
            </Button>
          </div>
        ) : null}
        {!item.removed && message.attachments.length > 0 ? (
          <TeamRelayAttachments
            attachments={message.attachments}
            onDownload={handlers.onDownload}
          />
        ) : null}
        {!item.removed && (message.reactions?.length ?? 0) > 0 ? (
          <TeamRelayReactions
            reactions={message.reactions!}
            people={overview.people}
            canReact={can.react}
            busy={busy}
            onToggle={(reaction) =>
              handlers.onReact(message, reaction.emoji, reaction.myEventId ? reaction : undefined)
            }
            onAdd={react}
          />
        ) : null}
        {thread !== null && thread.count > 0 && can.reply ? (
          <TeamRelayThreadSummary
            replyCount={thread.count}
            today={thread.today}
            recentReplies={recentReplies}
            people={overview.people}
            onOpen={(invoker) => handlers.onReply(message.id, invoker)}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Floats over the row's top edge. Timeline containers clip paint, so the timeline lifts that
 * clip from the row being hovered or focused (see `TIMELINE_ROW_OVERFLOW`).
 */
function MessageToolbar({
  message,
  own,
  can,
  busy,
  handlers,
  onReact,
}: {
  readonly message: TeamRelayChatMessage;
  readonly own: boolean;
  readonly can: TeamRelayMessageCapabilities;
  readonly busy: boolean;
  readonly handlers: TeamRelayMessageHandlers;
  readonly onReact: (emoji: string) => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="pointer-events-none absolute end-3 -top-4 z-10 flex items-center gap-0.5 rounded-lg border bg-popover p-0.5 text-popover-foreground opacity-0 shadow-md group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100 @md/pane:end-5 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:ms-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:shadow-none">
      {can.react && (
        <>
          {QUICK_REACTIONS.slice(0, 3).map((emoji) => (
            <Button
              key={emoji}
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`React with ${{ emoji }}`}
              onClick={() => onReact(emoji)}
            >
              {emoji}
            </Button>
          ))}
          <TeamRelayReactionPicker onPick={onReact} />
          <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
        </>
      )}
      {can.reply && (
        <SharedTooltipTrigger
          label={gt`Reply in thread`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Reply in thread`}
              onClick={(event) =>
                handlers.onReply(message.rootId ?? message.id, event.currentTarget)
              }
            >
              <MessageSquareReplyIcon />
            </Button>
          }
        />
      )}
      <SharedTooltipTrigger
        label={gt`Copy link`}
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Copy link`}
            onClick={() => copyToClipboard(handlers.messageLink(message), undefined)}
          >
            {isCopied ? <CheckIcon /> : <LinkIcon />}
          </Button>
        }
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Message actions`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {can.pin ? (
            <MenuItem onClick={() => handlers.onPin(message, !message.pinned)}>
              {message.pinned ? <PinOffIcon /> : <PinIcon />}
              {message.pinned ? gt`Unpin` : gt`Pin to channel`}
            </MenuItem>
          ) : null}
          {can.markUnread ? (
            <MenuItem onClick={() => handlers.onMarkUnread(message.id)}>
              <EyeOffIcon />
              <T>Mark unread from here</T>
            </MenuItem>
          ) : null}
          {own && can.edit ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => handlers.onEdit(message)}>
                <PencilIcon />
                <T context="verb, edit a message">Edit</T>
              </MenuItem>
              <MenuItem variant="destructive" onClick={() => handlers.onRemove(message)}>
                <Trash2Icon />
                <T context="verb, remove a message from view">Remove</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}

/**
 * The virtual list's item containers set `contain: paint`, which would cut off a row's toolbar
 * where it overlaps the row above. Lift it, and raise the container, only while a row is in use.
 */
export const TIMELINE_ROW_OVERFLOW = cn(
  "[&_[style*=contain]:has([data-relay-row]:hover)]:z-10 [&_[style*=contain]:has([data-relay-row]:hover)]:[contain:layout_style]!",
  "[&_[style*=contain]:has([data-relay-row]:focus-within)]:z-10 [&_[style*=contain]:has([data-relay-row]:focus-within)]:[contain:layout_style]!",
  "[&_[style*=contain]:has([data-popup-open])]:z-10 [&_[style*=contain]:has([data-popup-open])]:[contain:layout_style]!",
);
