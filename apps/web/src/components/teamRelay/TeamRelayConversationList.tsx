import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArchiveIcon, CompassIcon, HashIcon, LockIcon, PlusIcon, UsersIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Badge } from "../ui/badge";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import type { MessagingDialog } from "./messagingDialog";
import { channelTitle, displayName, unreadOf } from "./teamRelayChat.logic";

/** Arrow keys move between conversations, Home and End jump to the ends. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const links = [
    ...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-conversation]"),
  ];
  const index = links.indexOf(event.target as HTMLAnchorElement);
  if (index === -1) return;
  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? links.length - 1
        : Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), links.length - 1);
  links[next]?.focus();
}

/**
 * Channels, DMs, shared threads and confidential DMs, with unread badges. It lives in the main
 * sidebar in Messaging mode: Messaging has one rail, never a second column beside it.
 */
export function TeamRelayConversationList({
  environmentId,
  overview,
  selected,
  searchQuery,
  onSelect,
  onDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly selected: TeamRelayConversation | null;
  readonly searchQuery: string;
  readonly onSelect: () => void;
  readonly onDialog: (dialog: Exclude<MessagingDialog, null>) => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: selected } }),
  );
  const selectedKey = selected ? teamRelayConversationKey(selected) : null;
  const pings = live.data?.pings ?? {};
  const query = searchQuery.trim().toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(query);
  const visible = overview.channels.filter(
    (channel) =>
      channel.member && !channel.archived && (!query || matches(channelTitle(channel, overview))),
  );
  const peers = overview.confidentialPeers.filter(
    (peer) => !query || matches(displayName(peer.peer, overview.people)),
  );
  const archivedOpen =
    selected?._tag === "group"
      ? overview.channels.find(
          (c) => c.groupId === selected.groupId && c.archived && matches(c.name),
        )
      : undefined;
  const sections = [
    { title: gt`Channels`, kinds: ["public", "private"], kind: "channel" },
    { title: gt`Direct messages`, kinds: ["dm"], kind: "dm" },
    { title: gt`Shared threads`, kinds: ["t3_thread"], kind: "thread" },
  ] as const;

  return (
    <nav
      className="flex w-full min-w-0 flex-col gap-3"
      aria-label={gt`Conversations`}
      onKeyDown={moveFocus}
    >
      {query && visible.length === 0 && peers.length === 0 && !archivedOpen ? (
        <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">{gt`No results found.`}</p>
      ) : null}
      {sections.map((section) => {
        const channels = visible.filter((channel) =>
          (section.kinds as ReadonlyArray<string>).includes(channel.kind),
        );
        if (channels.length === 0 && (query || section.kind === "thread")) return null;
        return (
          <ConversationSection
            key={section.kind}
            title={section.title}
            actions={
              section.kind === "channel" ? (
                <>
                  <SidebarHeaderIconButton
                    label={gt`Browse channels`}
                    onClick={() => onDialog("browse")}
                  >
                    <CompassIcon />
                  </SidebarHeaderIconButton>
                  <SidebarHeaderIconButton
                    label={gt`New channel`}
                    onClick={() => onDialog("create")}
                  >
                    <PlusIcon />
                  </SidebarHeaderIconButton>
                </>
              ) : null
            }
          >
            {channels.length === 0 ? (
              <p className="px-2 text-sidebar-muted-foreground text-xs">
                {section.kind === "dm"
                  ? gt`Start a conversation with a teammate or bot.`
                  : gt`You haven't joined any channels yet.`}
              </p>
            ) : (
              <SidebarMenu>
                {channels.map((channel) => {
                  const key = teamRelayConversationKey({ _tag: "group", groupId: channel.groupId });
                  return (
                    <ConversationLink
                      key={key}
                      conversationKey={key}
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
                      onClick={onSelect}
                    />
                  );
                })}
              </SidebarMenu>
            )}
          </ConversationSection>
        );
      })}
      {(!query && overview.confidentialMode) || peers.length > 0 ? (
        <ConversationSection title={gt`Confidential`}>
          <SidebarMenu>
            {peers.map((peer) => {
              const key = teamRelayConversationKey({ _tag: "confidential", peer: peer.peer });
              return (
                <ConversationLink
                  key={key}
                  conversationKey={key}
                  active={key === selectedKey}
                  unread={unreadOf(peer, pings[key], key === selectedKey)}
                  icon={<LockIcon />}
                  label={displayName(peer.peer, overview.people)}
                  onClick={onSelect}
                />
              );
            })}
          </SidebarMenu>
        </ConversationSection>
      ) : null}
      {archivedOpen ? (
        <ConversationSection title={gt`Archived`}>
          <SidebarMenu>
            <ConversationLink
              conversationKey={teamRelayConversationKey({
                _tag: "group",
                groupId: archivedOpen.groupId,
              })}
              active
              unread={{ count: 0, mentions: 0, dot: false }}
              icon={<ArchiveIcon />}
              label={archivedOpen.name}
              onClick={onSelect}
            />
          </SidebarMenu>
        </ConversationSection>
      ) : null}
    </nav>
  );
}

function ConversationSection({
  title,
  actions,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center pl-2">
        <p className="flex-1 pt-1 pb-0.5 text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
          {title}
        </p>
        {actions}
      </div>
      {children}
    </div>
  );
}

function ConversationLink({
  conversationKey,
  active,
  unread,
  icon,
  label,
  onClick,
}: {
  readonly conversationKey: string;
  readonly active: boolean;
  readonly unread: ReturnType<typeof unreadOf>;
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const hasUnread = unread.count > 0 || unread.dot;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-conversation
        isActive={active}
        render={<Link to="/messaging/chat" search={{ c: conversationKey }} onClick={onClick} />}
      >
        {icon}
        <span
          className={
            hasUnread ? "flex-1 truncate font-semibold text-sidebar-foreground" : "flex-1 truncate"
          }
        >
          {label}
        </span>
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
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
