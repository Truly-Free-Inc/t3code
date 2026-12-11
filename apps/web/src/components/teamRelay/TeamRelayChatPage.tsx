import { useAtomValue } from "@effect/atom-react";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  CompassIcon,
  HashIcon,
  LockIcon,
  MessagesSquareIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";

import { isElectron } from "~/env";
import { resolveShortcutCommand } from "~/keybindings";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { isRelayAdminRole } from "../comms/comms.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useTeamRelayChatEnvironmentId } from "./teamRelayAvailability";
import {
  TeamRelayBrowseChannelsDialog,
  TeamRelayCreateChannelDialog,
  TeamRelayNewDmDialog,
} from "./TeamRelayChannelDialogs";
import { TeamRelayConversationPane, type TeamRelayJump } from "./TeamRelayConversationPane";
import { TeamRelaySearchDialog } from "./TeamRelaySearchDialog";
import { channelTitle, displayName, parseConversationKey, unreadOf } from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";

const SEARCH_COMMANDS = new Set(["chat.find", "messaging.search"]);

/**
 * Messaging: channels, DMs, confidential DMs and threads shared with this person. Messages
 * reach the browser only for the conversation on screen; the rest send a small ping.
 */
export function TeamRelayChatPage() {
  const gt = useGT();
  const environmentId = useTeamRelayChatEnvironmentId();
  return (
    <SidebarInset
      {...workspaceAreaProps("team-relay", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Messaging breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Messaging</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        {environmentId === null ? (
          <p className="p-6 text-muted-foreground text-sm">
            {gt`Messaging isn't set up for this server yet. Open Settings → Messaging to connect.`}
          </p>
        ) : (
          <TeamRelayChat key={environmentId} environmentId={environmentId} />
        )}
      </div>
    </SidebarInset>
  );
}

type Dialog = "search" | "create" | "browse" | "dm" | null;

/**
 * The Messaging client. It sizes by its own width, not the window's: under 768px it shows the
 * list or one conversation, and from 1024px a thread sits beside the stream.
 */
export function TeamRelayChat({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { readonly c?: string };
  const conversation = parseConversationKey(search.c);
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
    messages,
  );
  const status = useEnvironmentQuery(teamRelayEnvironment.status({ environmentId, input: {} }));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { act } = useTeamRelayChatAction(environmentId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [jump, setJump] = useState<TeamRelayJump | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const isOrgAdmin = isRelayAdminRole(status.data?.identity?.orgRole ?? null);

  const select = (next: TeamRelayConversation | null) => {
    setJump(null);
    void navigate({
      to: "/messaging/chat",
      search: next ? { c: teamRelayConversationKey(next) } : {},
    });
  };
  const jumpTo = async (groupId: string, messageId: string) => {
    const target: TeamRelayConversation = { _tag: "group", groupId };
    const around = await act({
      _tag: "fetchAround",
      around: { conversation: target, eventId: messageId, before: 25, after: 25 },
    });
    void navigate({ to: "/messaging/chat", search: { c: teamRelayConversationKey(target) } });
    setJump({ key: Date.now(), messageId, page: around?.around ?? null });
  };

  const openSearch = useEffectEvent(() => setDialog("search"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A window keydown listener: Mod+F opens Messaging search while this page is mounted.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      const command = resolveShortcutCommand(event, keybindings, {
        matchCommand: (candidate) => SEARCH_COMMANDS.has(candidate),
        readContext: () => ({ terminalFocus: false, previewFocus: false }),
      });
      if (command === null || !SEARCH_COMMANDS.has(command)) return;
      event.preventDefault();
      event.stopPropagation();
      openSearch();
    };
    const view = root.current?.ownerDocument.defaultView ?? window;
    view.addEventListener("keydown", onKeyDown, true);
    return () => view.removeEventListener("keydown", onKeyDown, true);
  }, [keybindings]);

  if (overview.data === null) {
    return overview.error ? (
      <div className="grid justify-items-start gap-2 p-6" role="alert">
        <p className="text-destructive text-sm">
          {teamRelayFailure(overview.failure) ?? overview.error}
        </p>
        <Button size="xs" variant="outline" onClick={() => overview.refresh()}>
          <T>Try again</T>
        </Button>
      </div>
    ) : (
      <div
        className="flex min-h-0 flex-1"
        aria-busy="true"
        aria-label={gt`Connecting to Messaging`}
      >
        <div className="hidden w-64 shrink-0 gap-2 p-3 md:grid md:content-start">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="h-6 w-full" />
          ))}
        </div>
        <p className="p-6 text-muted-foreground text-sm">{gt`Connecting to Messaging…`}</p>
      </div>
    );
  }
  const data = overview.data;
  const groupId = conversation?._tag === "group" ? conversation.groupId : null;

  return (
    <div ref={root} className="@container/messaging flex min-h-0 flex-1">
      <ConversationList
        environmentId={environmentId}
        overview={data}
        selected={conversation}
        className={conversation === null ? "flex" : "hidden @3xl/messaging:flex"}
        onSelect={select}
        onDialog={setDialog}
      />
      <main
        className={cn(
          "relative min-h-0 min-w-0 flex-1 flex-col @3xl/messaging:border-l",
          conversation === null ? "hidden @3xl/messaging:flex" : "flex",
        )}
      >
        {notice ? (
          <p className="border-b bg-warning-surface px-4 py-1.5 text-xs" role="status">
            {notice}
            <Button size="xs" variant="link" onClick={() => setNotice(null)}>
              <T context="dismiss a notice">Dismiss</T>
            </Button>
          </p>
        ) : null}
        {conversation === null ? (
          <EmptyState overview={data} onDialog={setDialog} />
        ) : (
          <TeamRelayConversationPane
            key={`${teamRelayConversationKey(conversation)}:${jump?.key ?? 0}`}
            environmentId={environmentId}
            overview={data}
            conversation={conversation}
            isOrgAdmin={isOrgAdmin}
            jump={jump}
            onBack={() => select(null)}
            onSearch={() => setDialog("search")}
            onOverviewChanged={() => overview.refresh()}
          />
        )}
      </main>
      {dialog === "search" ? (
        <TeamRelaySearchDialog
          environmentId={environmentId}
          overview={data}
          currentGroupId={groupId}
          onClose={() => setDialog(null)}
          onJump={(hitGroupId, messageId) => void jumpTo(hitGroupId, messageId)}
        />
      ) : null}
      {dialog === "create" ? (
        <TeamRelayCreateChannelDialog
          environmentId={environmentId}
          overview={data}
          onClose={() => setDialog(null)}
          onCreated={(created, warning) => {
            setDialog(null);
            setNotice(warning);
            overview.refresh();
            select({ _tag: "group", groupId: created });
          }}
        />
      ) : null}
      {dialog === "browse" ? (
        <TeamRelayBrowseChannelsDialog
          environmentId={environmentId}
          overview={data}
          onClose={() => setDialog(null)}
          onChanged={() => overview.refresh()}
          onOpen={(opened) => {
            setDialog(null);
            select({ _tag: "group", groupId: opened });
          }}
        />
      ) : null}
      {dialog === "dm" ? (
        <TeamRelayNewDmDialog
          environmentId={environmentId}
          overview={data}
          onClose={() => setDialog(null)}
          onStarted={(next) => {
            setDialog(null);
            select(next);
          }}
        />
      ) : null}
    </div>
  );
}

function EmptyState({
  overview,
  onDialog,
}: {
  readonly overview: TeamRelayChatOverview;
  readonly onDialog: (dialog: Dialog) => void;
}) {
  const gt = useGT();
  const joined = overview.channels.some((channel) => channel.member);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <MessagesSquareIcon aria-hidden className="size-10 opacity-40" />
      <div className="grid gap-1">
        <p className="font-medium">
          {joined ? gt`Pick a channel or conversation` : gt`Welcome to Messaging`}
        </p>
        <p className="max-w-sm text-muted-foreground text-sm">
          {joined
            ? gt`Or start something new. Everything here is kept forever.`
            : gt`Join a channel to see what your team is talking about, or start a conversation with a teammate or bot.`}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" variant="outline" onClick={() => onDialog("browse")}>
          <CompassIcon />
          <T>Browse channels</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => onDialog("dm")}>
          <UsersIcon />
          <T>New message</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => onDialog("search")}>
          <SearchIcon />
          <T>Search</T>
        </Button>
      </div>
    </div>
  );
}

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

function ConversationList({
  environmentId,
  overview,
  selected,
  className,
  onSelect,
  onDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly selected: TeamRelayConversation | null;
  readonly className: string;
  readonly onSelect: (conversation: TeamRelayConversation) => void;
  readonly onDialog: (dialog: Dialog) => void;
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
      className={cn(
        "w-full shrink-0 flex-col gap-4 overflow-y-auto p-3 @3xl/messaging:w-64",
        className,
      )}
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
  readonly icon: React.ReactNode;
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
