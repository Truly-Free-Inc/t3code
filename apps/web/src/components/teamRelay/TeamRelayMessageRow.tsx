import type {
  TeamRelayAttachment,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayReaction,
  TeamRelayThreadActivityEntry,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  LinkIcon,
  CheckIcon,
  EllipsisIcon,
  EyeOffIcon,
  MessageSquareReplyIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
} from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import ChatMarkdown from "../ChatMarkdown";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PersonDmAvatar } from "./TeamRelayConversationList";
import { TeamRelayReactionPicker } from "./TeamRelayReactionPicker";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  displayName,
  QUICK_REACTIONS,
  splitMentions,
  type TeamRelayMessageItem,
} from "./teamRelayChat.logic";

const RELAY_MARKDOWN = { userMessage: true, githubEmoji: true };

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
  replyCount,
  compact = false,
  recentReplies,
  can,
  handlers,
  highlighted,
  busy,
}: {
  readonly item: TeamRelayMessageItem;
  readonly overview: TeamRelayChatOverview;
  /** Shown under a thread's first message in the channel; null inside the thread itself. */
  readonly compact?: boolean;
  readonly recentReplies?: readonly TeamRelayChatMessage[] | undefined;
  readonly replyCount: number | null;
  readonly can: TeamRelayMessageCapabilities;
  readonly handlers: TeamRelayMessageHandlers;
  readonly highlighted: boolean;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const message = item.message;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const react = (emoji: string) =>
    handlers.onReact(
      message,
      emoji,
      message.reactions?.find((r) => r.emoji === emoji && r.myEventId),
    );
  const own = message.author === overview.me;
  const author = overview.people.find((person) => person.pubkey === message.author);
  const botThread = message.botThread;
  const canOpenBotThread =
    botThread !== undefined && overview.channels.some((c) => c.groupId === botThread);
  // The bot's host accepts only the asker's answer; everyone else sees the buttons disabled.
  const asker = message.approval?.askers.includes(overview.me) === true;
  const time = new Date(message.createdAt * 1000);
  const lastReply = recentReplies?.at(-1);
  const mentioned = message.mentions?.includes(overview.me) && !item.removed;
  const hasMenu =
    !item.removed && (can.reply || can.react || can.pin || can.markUnread || (own && can.edit));

  return (
    <div
      data-message-id={message.id}
      className={cn(
        "group/message relative flex flex-col gap-0.5 py-1.5 pe-4 ps-16 hover:bg-muted/40",
        compact && "py-0.5",
        mentioned && "bg-warning-surface",
        highlighted && "bg-warning-surface ring-1 ring-warning/40 ring-inset",
      )}
    >
      {!compact && (
        <div className="absolute start-7 top-2">
          <PersonDmAvatar
            seed={message.author}
            name={displayName(message.author, overview.people)}
          />
        </div>
      )}
      <div className="flex items-baseline gap-2 text-xs">
        <div className={cn("flex min-w-0 items-baseline gap-2", compact && "sr-only")}>
          <span className="truncate font-medium">
            {displayName(message.author, overview.people)}
          </span>
          {author?.bot ? (
            <Badge variant="outline" size="sm">
              <T context="noun, an AI bot">Bot</T>
            </Badge>
          ) : null}
        </div>
        <time
          className={cn(
            "shrink-0 text-muted-foreground",
            compact &&
              "absolute start-0 top-1 w-16 text-center text-3xs opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100",
          )}
          dateTime={time.toISOString()}
        >
          {time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </time>
        {message.edited && !item.removed ? (
          <span className="text-muted-foreground">{gt`(edited)`}</span>
        ) : null}
        {message.pinned && !item.removed ? (
          <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
        {hasMenu ? (
          <div className="pointer-events-none absolute end-2 -top-3 z-10 flex items-center rounded-md border bg-popover p-0.5 shadow-sm opacity-0 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100 has-[[data-popup-open]]:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:ms-auto [@media(hover:none)]:opacity-100">
            {can.react && (
              <>
                {QUICK_REACTIONS.slice(0, 3).map((emoji) => (
                  <Button
                    key={emoji}
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    aria-label={gt`React with ${{ emoji }}`}
                    onClick={() => react(emoji)}
                  >
                    {emoji}
                  </Button>
                ))}
                <TeamRelayReactionPicker onPick={react} />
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
        ) : null}
      </div>
      {item.removed ? (
        <p className="text-muted-foreground text-sm italic">
          {own ? gt`You removed this message. Others can't see it.` : gt`This message was removed.`}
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
          className="min-w-0 break-words text-sm [&_mark]:rounded-sm [&_mark]:bg-primary/10 [&_mark]:px-0.5 [&_mark]:font-medium [&_mark]:text-primary"
        />
      )}
      {!item.removed && message.approval !== undefined ? (
        <div className="flex gap-1">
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
        <div className="flex flex-wrap gap-1">
          {message.attachments.map((attachment) => (
            <Button
              key={attachment.sha256}
              size="xs"
              variant="outline"
              onClick={() => handlers.onDownload(attachment)}
            >
              <PaperclipIcon />
              <span className="max-w-56 truncate">{attachment.name}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {!item.removed && (message.reactions?.length ?? 0) > 0 ? (
        <div className="flex flex-wrap gap-1">
          {message.reactions!.map((reaction) => (
            <SharedTooltipTrigger
              key={reaction.emoji}
              label={
                reaction.authors?.map((key) => displayName(key, overview.people)).join(", ") ??
                reaction.emoji
              }
              render={
                <Button
                  size="xs"
                  variant={reaction.myEventId ? "secondary" : "outline"}
                  aria-pressed={reaction.myEventId !== undefined}
                  disabled={!can.react || busy}
                  aria-label={gt`${{ emoji: reaction.emoji }} ${{ count: reaction.count }}`}
                  onClick={() =>
                    handlers.onReact(
                      message,
                      reaction.emoji,
                      reaction.myEventId ? reaction : undefined,
                    )
                  }
                >
                  <span aria-hidden>{reaction.emoji}</span>
                  <span aria-hidden>{reaction.count}</span>
                </Button>
              }
            />
          ))}
        </div>
      ) : null}
      {replyCount !== null && replyCount > 0 && can.reply ? (
        <div>
          <Button
            size="xs"
            variant="link"
            onClick={(event) => handlers.onReply(message.id, event.currentTarget)}
          >
            {lastReply ? (
              <span className="flex -space-x-1">
                {[...new Set(recentReplies?.map((reply) => reply.author))].map((key) => (
                  <PersonDmAvatar key={key} seed={key} name={displayName(key, overview.people)} />
                ))}
              </span>
            ) : (
              <MessageSquareReplyIcon />
            )}
            {replyCount === 1 ? gt`1 reply` : gt`${{ count: replyCount }} replies`}
          </Button>
          {lastReply && (
            <time
              className="ms-1 text-muted-foreground text-xs"
              dateTime={new Date(lastReply.createdAt * 1000).toISOString()}
            >
              {new Date(lastReply.createdAt * 1000).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function TeamRelayActivityRow({ entry }: { readonly entry: TeamRelayThreadActivityEntry }) {
  const gt = useGT();
  const activity = entry.activity;
  switch (activity._tag) {
    case "message":
      return (
        <div className="flex flex-col gap-0.5 px-4 py-1.5">
          <span className="text-muted-foreground text-xs">
            {activity.role === "assistant"
              ? gt`Agent`
              : activity.role === "user"
                ? gt`Owner`
                : gt`System`}
          </span>
          <p className="whitespace-pre-wrap break-words rounded-md bg-muted/50 px-2 py-1 text-sm">
            {activity.text}
            {activity.truncated ? (
              <span className="text-muted-foreground"> {gt`(shortened)`}</span>
            ) : null}
          </p>
        </div>
      );
    case "run":
      return (
        <p className="px-4 py-0.5 text-muted-foreground text-xs">{gt`Run ${{ status: activity.status }}`}</p>
      );
    case "request":
      return (
        <p className="px-4 py-0.5 text-muted-foreground text-xs">
          {gt`Approval request ${{ status: activity.status }}`}
        </p>
      );
    case "actionResult":
      return activity.outcome === "done" ? null : (
        <p className="px-4 py-0.5 text-muted-foreground text-xs" role="note">
          {activity.outcome === "refused"
            ? gt`The host refused an action: ${{ reason: activity.reason ?? "" }}`
            : gt`The host doesn't support that action: ${{ reason: activity.reason ?? "" }}`}
        </p>
      );
  }
}
