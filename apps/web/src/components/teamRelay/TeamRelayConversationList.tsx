import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatChannel,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CornerDownLeftIcon,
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
import { BotAvatar } from "../bots/botPresentation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { MessagingDialog } from "./messagingDialog";
import { channelTitle, displayName, unreadOf } from "./teamRelayChat.logic";

type DmPresence = "online" | "away" | "dnd" | "offline";

const AVATAR_TONES = [
  "bg-info/15 text-info-foreground",
  "bg-success/15 text-success-foreground",
  "bg-warning/15 text-warning-foreground",
  "bg-primary/15 text-primary",
  "bg-destructive/15 text-destructive",
  "bg-sidebar-row-selected text-sidebar-foreground",
] as const;

const PRESENCE_DOT_CLASSES: Record<DmPresence, string> = {
  online: "bg-success",
  away: "bg-warning",
  dnd: "bg-destructive",
  offline: "bg-sidebar border border-sidebar-muted-foreground/60",
};

function initialsForName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ""}${words[words.length - 1]![0] ?? ""}`.toUpperCase();
}

function avatarToneForSeed(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length]!;
}

export function PersonDmAvatar({
  name,
  seed,
  presence,
}: {
  readonly name: string;
  readonly seed: string;
  readonly presence?: DmPresence;
}) {
  return (
    <span
      data-dm-avatar="person"
      aria-hidden
      className={cn(
        "relative inline-flex size-5 shrink-0 items-center justify-center rounded-full font-semibold text-3xs leading-none select-none",
        avatarToneForSeed(seed),
      )}
    >
      {initialsForName(name)}
      {presence && (
        <span
          data-presence-dot={presence}
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar",
            PRESENCE_DOT_CLASSES[presence],
          )}
        />
      )}
    </span>
  );
}

function BotDmAvatar({ seed }: { readonly seed: string }) {
  return (
    <span data-dm-avatar="bot" aria-hidden className="relative inline-flex shrink-0">
      <BotAvatar seed={seed} size="xs" />
      <span
        data-presence-dot="online"
        className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-success ring-2 ring-sidebar"
      />
    </span>
  );
}

function dmIconForChannel(
  channel: TeamRelayChatChannel,
  overview: TeamRelayChatOverview,
  label: string,
): ReactNode {
  const otherMembers = channel.members.filter((member) => member !== overview.me);
  if (otherMembers.length > 1) {
    return <UsersIcon data-dm-avatar="group" aria-hidden />;
  }
  const peerPubkey = otherMembers[0];
  const peerPerson = peerPubkey
    ? overview.people.find((person) => person.pubkey === peerPubkey)
    : undefined;
  if (peerPerson?.bot === true) {
    return <BotDmAvatar seed={peerPubkey ?? channel.groupId} />;
  }
  return <PersonDmAvatar presence="offline" name={label} seed={peerPubkey ?? channel.groupId} />;
}

/** Arrow keys move between conversations, Home and End jump to the ends. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-conversation]")];
  const index = links.indexOf(event.target as HTMLElement);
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
  searchQuery = "",
  onSelect,
  onDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly selected: TeamRelayConversation | null;
  readonly searchQuery?: string;
  readonly onSelect: () => void;
  readonly onDialog: (
    dialog: Exclude<MessagingDialog, null>,
    options?: { readonly initialQuery?: string },
  ) => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: selected } }),
  );
  const selectedKey = selected ? teamRelayConversationKey(selected) : null;
  const pings = live.data?.pings ?? {};
  const trimmedQuery = searchQuery.trim();
  const needle = trimmedQuery.toLowerCase();
  const matchesQuery = (text: string) => needle === "" || text.toLowerCase().includes(needle);
  const visible = overview.channels.filter(
    (channel) =>
      channel.member && !channel.archived && matchesQuery(channelTitle(channel, overview)),
  );
  const sections = [
    { title: gt`Channels`, kinds: ["public", "private"], add: "create" as const },
    { title: gt`Direct messages`, kinds: ["dm"], add: "dm" as const },
    { title: gt`Shared threads`, kinds: ["t3_thread"], add: null },
  ] as const;
  const confidentialPeers = overview.confidentialPeers.filter((peer) =>
    matchesQuery(displayName(peer.peer, overview.people)),
  );
  const archivedOpen =
    selected?._tag === "group"
      ? overview.channels.find(
          (c) => c.groupId === selected.groupId && c.archived && matchesQuery(c.name),
        )
      : undefined;

  return (
    <nav
      className="flex w-full min-w-0 flex-col gap-4"
      aria-label={gt`Conversations`}
      onKeyDown={moveFocus}
    >
      {sections.map((section) => {
        const channels = visible.filter((channel) =>
          (section.kinds as ReadonlyArray<string>).includes(channel.kind),
        );
        if (channels.length === 0 && (section.add === null || needle !== "")) return null;
        return (
          <div key={section.title} className="grid gap-0.5">
            <div className="flex items-center justify-between px-2 pb-1">
              <p className="font-medium text-sidebar-muted-foreground text-xs">{section.title}</p>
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
              <p className="px-2 text-sidebar-muted-foreground text-xs">
                {section.add === "dm"
                  ? gt`Start a conversation with a teammate or bot.`
                  : gt`You haven't joined any channels yet.`}
              </p>
            ) : null}
            <SidebarMenu>
              {channels.map((channel) => {
                const key = teamRelayConversationKey({ _tag: "group", groupId: channel.groupId });
                const label = channelTitle(channel, overview);
                return (
                  <ConversationLink
                    key={key}
                    conversationKey={key}
                    active={key === selectedKey}
                    unread={unreadOf(channel, pings[key], key === selectedKey)}
                    icon={
                      channel.kind === "dm" ? (
                        dmIconForChannel(channel, overview, label)
                      ) : channel.kind === "private" ? (
                        <LockIcon aria-hidden />
                      ) : (
                        <HashIcon aria-hidden />
                      )
                    }
                    label={label}
                    onClick={onSelect}
                  />
                );
              })}
            </SidebarMenu>
          </div>
        );
      })}
      {(overview.confidentialMode || confidentialPeers.length > 0) &&
      (needle === "" || confidentialPeers.length > 0) ? (
        <div className="grid gap-0.5">
          <p className="px-2 pb-1 font-medium text-sidebar-muted-foreground text-xs">
            {gt`Confidential`}
          </p>
          <SidebarMenu>
            {confidentialPeers.map((peer) => {
              const key = teamRelayConversationKey({ _tag: "confidential", peer: peer.peer });
              return (
                <ConversationLink
                  key={key}
                  conversationKey={key}
                  active={key === selectedKey}
                  unread={unreadOf(
                    { lastActivityAt: peer.lastActivityAt },
                    pings[key],
                    key === selectedKey,
                  )}
                  icon={<LockIcon aria-hidden />}
                  label={displayName(peer.peer, overview.people)}
                  onClick={onSelect}
                />
              );
            })}
          </SidebarMenu>
        </div>
      ) : null}
      {archivedOpen ? (
        <div className="grid gap-0.5">
          <p className="px-2 pb-1 font-medium text-sidebar-muted-foreground text-xs">
            {gt`Archived`}
          </p>
          <SidebarMenu>
            <ConversationLink
              conversationKey={teamRelayConversationKey({
                _tag: "group",
                groupId: archivedOpen.groupId,
              })}
              active
              unread={{ count: 0, mentions: 0, dot: false }}
              icon={<ArchiveIcon aria-hidden />}
              label={archivedOpen.name}
              onClick={onSelect}
            />
          </SidebarMenu>
        </div>
      ) : null}
      {trimmedQuery !== "" ? (
        <div className="border-t border-sidebar-border/60 pt-2">
          <button
            type="button"
            data-conversation
            data-sidebar-row="conv:search-all"
            className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-sidebar-foreground text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onDialog("search", { initialQuery: trimmedQuery })}
          >
            <SearchIcon aria-hidden className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
            <span className="min-w-0 flex-1 truncate">
              {gt`Search all messages for "${{ query: trimmedQuery }}"`}
            </span>
            <CornerDownLeftIcon
              aria-hidden
              className="size-3 shrink-0 text-sidebar-muted-foreground"
            />
          </button>
        </div>
      ) : null}
    </nav>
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
  const hasUnread = unread.count > 0 || unread.mentions > 0 || unread.dot;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-conversation
        data-sidebar-row={`conv:${conversationKey}`}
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
