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
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  HashIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Button } from "../ui/button";
import type { MessagingDialog } from "./messagingDialog";
import { TeamRelayAvatar } from "./TeamRelayAvatar";
import { distinctPeople, personKey, personOf } from "./teamRelayAvatar.logic";
import { channelTitle, displayName, unreadOf } from "./teamRelayChat.logic";

function dmIconForChannel(
  channel: TeamRelayChatChannel,
  overview: TeamRelayChatOverview,
): ReactNode {
  const me = personKey(overview.me, overview.people);
  const others = distinctPeople(channel.members, overview.people).filter((key) => key !== me);
  if (others.length > 1) {
    return (
      <span
        data-dm-avatar="group"
        aria-hidden
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm bg-sidebar-foreground/10 font-semibold text-2xs text-sidebar-foreground tabular-nums"
      >
        {others.length + 1}
      </span>
    );
  }
  const peer = others[0] ?? channel.groupId;
  const bot = personOf(peer, overview.people)?.bot === true;
  return (
    <TeamRelayAvatar
      pubkey={peer}
      people={overview.people}
      size={20}
      surface="sidebar"
      presence={bot ? "online" : "offline"}
    />
  );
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
    { id: "channels", title: gt`Channels`, kinds: ["public", "private"], add: "create" as const },
    { id: "dms", title: gt`Direct messages`, kinds: ["dm"], add: "dm" as const },
    { id: "threads", title: gt`Shared threads`, kinds: ["t3_thread"], add: null },
  ] as const;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSection = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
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
        const open = needle !== "" || !collapsed.has(section.id);
        const rows = channels
          .map((channel) => {
            const key = teamRelayConversationKey({ _tag: "group", groupId: channel.groupId });
            return { channel, key, unread: unreadOf(channel, pings[key], key === selectedKey) };
          })
          // A collapsed section keeps the open conversation and anything unread, like Slack.
          .filter((row) => open || row.key === selectedKey || hasUnread(row.unread));
        return (
          <ConversationSection
            key={section.id}
            title={section.title}
            open={open}
            onToggle={needle === "" ? () => toggleSection(section.id) : undefined}
            addLabel={
              section.add === "create"
                ? gt`New channel`
                : section.add === "dm"
                  ? gt`New message`
                  : null
            }
            onAdd={section.add && channels.length > 0 ? () => onDialog(section.add) : undefined}
          >
            {open && channels.length === 0 ? (
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    data-conversation
                    variant="tinted"
                    onClick={() => onDialog(section.add === "dm" ? "dm" : "browse")}
                  >
                    <PlusIcon aria-hidden />
                    <span>{section.add === "dm" ? gt`New message` : gt`Browse channels`}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            ) : null}
            <SidebarMenu>
              {rows.map(({ channel, key, unread }) => (
                <ConversationLink
                  key={key}
                  conversationKey={key}
                  active={key === selectedKey}
                  unread={unread}
                  icon={
                    channel.kind === "dm" ? (
                      dmIconForChannel(channel, overview)
                    ) : channel.kind === "private" ? (
                      <LockIcon aria-hidden />
                    ) : (
                      <HashIcon aria-hidden />
                    )
                  }
                  label={channelTitle(channel, overview)}
                  onClick={onSelect}
                />
              ))}
            </SidebarMenu>
          </ConversationSection>
        );
      })}
      {(overview.confidentialMode || confidentialPeers.length > 0) &&
      (needle === "" || confidentialPeers.length > 0) ? (
        <ConversationSection title={gt`Confidential`} open>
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
        </ConversationSection>
      ) : null}
      {archivedOpen ? (
        <ConversationSection title={gt`Archived`} open>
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
        </ConversationSection>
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

function hasUnread(unread: ReturnType<typeof unreadOf>) {
  return unread.count > 0 || unread.mentions > 0 || unread.dot;
}

/** A Slack-style section: a caret title that folds it, and an add button shown on hover. */
function ConversationSection({
  title,
  open,
  onToggle,
  addLabel = null,
  onAdd,
  children,
}: {
  readonly title: string;
  readonly open: boolean;
  readonly onToggle?: (() => void) | undefined;
  readonly addLabel?: string | null;
  readonly onAdd?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const Caret = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section aria-label={title} className="group/section grid gap-0.5">
      <div className="flex h-7 items-center gap-1 pr-1">
        {onToggle ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1 font-medium text-sidebar-muted-foreground text-xs outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <Caret aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{title}</span>
          </button>
        ) : (
          <p className="truncate px-2 font-medium text-sidebar-muted-foreground text-xs">{title}</p>
        )}
        {addLabel && onAdd ? (
          <span className="ml-auto flex opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100 pointer-coarse:opacity-100">
            <Button size="icon-xs" variant="ghost-muted" aria-label={addLabel} onClick={onAdd}>
              <PlusIcon />
            </Button>
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** One pill for every count: muted for unread messages, primary for mentions. */
function CountPill({
  mention,
  label,
  value,
}: {
  readonly mention: boolean;
  readonly label: string;
  readonly value: number;
}) {
  return (
    <span
      aria-label={label}
      data-count-pill={mention ? "mention" : "unread"}
      className={cn(
        "ml-auto inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1.5 font-semibold text-2xs tabular-nums leading-none",
        mention
          ? "bg-primary text-primary-foreground"
          : "bg-sidebar-foreground/10 text-sidebar-foreground",
      )}
    >
      {value > 99 ? "99+" : value}
    </span>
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
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-conversation
        data-sidebar-row={`conv:${conversationKey}`}
        variant="tinted"
        isActive={active}
        render={<Link to="/messaging/chat" search={{ c: conversationKey }} onClick={onClick} />}
      >
        {icon}
        <span
          className={cn(
            "flex-1 truncate",
            hasUnread(unread) && "font-bold text-sidebar-foreground",
          )}
        >
          {label}
        </span>
        {unread.mentions > 0 ? (
          <CountPill
            mention
            value={unread.mentions}
            label={gt`${{ count: unread.mentions }} mentions`}
          />
        ) : unread.count > 0 ? (
          <CountPill
            mention={false}
            value={unread.count}
            label={gt`${{ count: unread.count }} unread`}
          />
        ) : unread.dot ? (
          <span
            aria-label={gt`New activity`}
            className="mr-1.5 size-2 shrink-0 rounded-full bg-primary"
          />
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
