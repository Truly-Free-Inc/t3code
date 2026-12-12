import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  CompassIcon,
  HashIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { MessagingDialog } from "./messagingDialog";
import { channelTitle, displayName, unreadOf } from "./teamRelayChat.logic";

/** Arrow keys move between conversations, Home and End jump to the ends. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-conversation]"),
  ];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index === -1) return;
  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), buttons.length - 1);
  buttons[next]?.focus();
}

/**
 * Channels, DMs, shared threads and confidential DMs, with unread badges. It lives in the main
 * sidebar in Messaging mode: Messaging has one rail, never a second column beside it.
 */
export function TeamRelayConversationList({
  environmentId,
  overview,
  selected,
  onSelect,
  onDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly selected: TeamRelayConversation | null;
  readonly onSelect: (conversation: TeamRelayConversation) => void;
  readonly onDialog: (dialog: Exclude<MessagingDialog, null>) => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: selected } }),
  );
  const selectedKey = selected ? teamRelayConversationKey(selected) : null;
  const pings = live.data?.pings ?? {};
  const visible = overview.channels.filter((channel) => channel.member && !channel.archived);
  const sections = [
    { title: gt`Channels`, kinds: ["public", "private"], add: "create" as const },
    { title: gt`Direct messages`, kinds: ["dm"], add: "dm" as const },
    { title: gt`Shared threads`, kinds: ["t3_thread"], add: null },
  ] as const;
  const archivedOpen =
    selected?._tag === "group"
      ? overview.channels.find((c) => c.groupId === selected.groupId && c.archived)
      : undefined;

  return (
    <nav
      className="flex w-full min-w-0 flex-col gap-4 px-2"
      aria-label={gt`Conversations`}
      onKeyDown={moveFocus}
    >
      <div className="grid grid-cols-2 gap-1">
        <Button size="sm" variant="outline" onClick={() => onDialog("search")}>
          <SearchIcon />
          <T>Search</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => onDialog("browse")}>
          <CompassIcon />
          <T>Browse</T>
        </Button>
      </div>
      {sections.map((section) => {
        const channels = visible.filter((channel) =>
          (section.kinds as ReadonlyArray<string>).includes(channel.kind),
        );
        if (channels.length === 0 && section.add === null) return null;
        return (
          <div key={section.title} className="grid gap-0.5">
            <div className="flex items-center justify-between px-2 pb-1">
              <p className="font-medium text-muted-foreground text-xs">{section.title}</p>
              {section.add ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={section.add === "create" ? gt`New channel` : gt`New message`}
                  onClick={() => onDialog(section.add)}
                >
                  <PlusIcon />
                </Button>
              ) : null}
            </div>
            {channels.length === 0 ? (
              <p className="px-2 text-muted-foreground text-xs">
                {section.add === "dm"
                  ? gt`Start a conversation with a teammate or bot.`
                  : gt`You haven't joined any channels yet.`}
              </p>
            ) : null}
            {channels.map((channel) => {
              const key = `g:${channel.groupId}`;
              return (
                <ListButton
                  key={key}
                  active={key === selectedKey}
                  unread={unreadOf(channel, pings[key], key === selectedKey)}
                  icon={
                    channel.kind === "dm" ? (
                      <UsersIcon />
                    ) : channel.kind === "private" ? (
                      <LockIcon />
                    ) : (
                      <HashIcon />
                    )
                  }
                  label={channelTitle(channel, overview)}
                  onClick={() => onSelect({ _tag: "group", groupId: channel.groupId })}
                />
              );
            })}
          </div>
        );
      })}
      {overview.confidentialMode || overview.confidentialPeers.length > 0 ? (
        <div className="grid gap-0.5">
          <p className="px-2 pb-1 font-medium text-muted-foreground text-xs">{gt`Confidential`}</p>
          {overview.confidentialPeers.map((peer) => {
            const key = `c:${peer.peer}`;
            return (
              <ListButton
                key={key}
                active={key === selectedKey}
                unread={unreadOf(
                  { lastActivityAt: peer.lastActivityAt },
                  pings[key],
                  key === selectedKey,
                )}
                icon={<LockIcon />}
                label={displayName(peer.peer, overview.people)}
                onClick={() => onSelect({ _tag: "confidential", peer: peer.peer })}
              />
            );
          })}
        </div>
      ) : null}
      {archivedOpen ? (
        <div className="grid gap-0.5">
          <p className="px-2 pb-1 font-medium text-muted-foreground text-xs">{gt`Archived`}</p>
          <ListButton
            active
            unread={{ count: 0, mentions: 0, dot: false }}
            icon={<ArchiveIcon />}
            label={archivedOpen.name}
            onClick={() => onSelect({ _tag: "group", groupId: archivedOpen.groupId })}
          />
        </div>
      ) : null}
    </nav>
  );
}

function ListButton({
  active,
  unread,
  icon,
  label,
  onClick,
}: {
  readonly active: boolean;
  readonly unread: ReturnType<typeof unreadOf>;
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const hasUnread = unread.count > 0 || unread.dot;
  return (
    <button
      type="button"
      data-conversation
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:opacity-60",
        active && "bg-accent",
        hasUnread && "font-semibold",
      )}
      onClick={onClick}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {unread.mentions > 0 ? (
        <Badge size="sm" aria-label={gt`${{ count: unread.mentions }} mentions`}>
          @{unread.mentions}
        </Badge>
      ) : unread.count > 0 ? (
        <Badge size="sm" variant="secondary" aria-label={gt`${{ count: unread.count }} unread`}>
          {unread.count > 99 ? "99+" : unread.count}
        </Badge>
      ) : unread.dot ? (
        <span aria-label={gt`New activity`} className="size-2 rounded-full bg-primary" />
      ) : null}
    </button>
  );
}
