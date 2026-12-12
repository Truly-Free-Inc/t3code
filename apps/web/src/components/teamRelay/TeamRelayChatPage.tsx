import { useAtomValue } from "@effect/atom-react";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CompassIcon, MessagesSquareIcon, SearchIcon, UsersIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { resolveShortcutCommand } from "~/keybindings";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { isRelayAdminRole } from "../comms/comms.logic";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { useSidebarMobile } from "../ui/sidebar";
import { MessagingHeader } from "./MessagingHeader";
import {
  TeamRelayBrowseChannelsDialog,
  TeamRelayCreateChannelDialog,
  TeamRelayNewDmDialog,
} from "./TeamRelayChannelDialogs";
import { TeamRelayConversationPane, type TeamRelayJump } from "./TeamRelayConversationPane";
import { TeamRelaySearchDialog } from "./TeamRelaySearchDialog";
import { parseConversationKey } from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";
import {
  openMessagingDialog,
  useMessagingDialog,
  useMessagingDialogInitialQuery,
  type MessagingDialog,
} from "./messagingDialog";

const SEARCH_COMMANDS = new Set(["chat.find", "messaging.search"]);

/**
 * Messaging: channels, DMs, confidential DMs and threads shared with this person. Messages
 * reach the browser only for the conversation on screen; the rest send a small ping.
 */
export function TeamRelayChat({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const search = useSearch({ strict: false }) as { readonly c?: string };
  const conversation = parseConversationKey(search.c);
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
    messages,
  );
  const status = useEnvironmentQuery(teamRelayEnvironment.status({ environmentId, input: {} }));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { act } = useTeamRelayChatAction(environmentId);
  const dialog = useMessagingDialog();
  const initialSearchQuery = useMessagingDialogInitialQuery();
  const setDialog = openMessagingDialog;
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [jump, setJump] = useState<(TeamRelayJump & { groupId: string }) | null>(null);
  const [notice, setNotice] = useState<{ groupId: string; text: string } | null>(null);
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
    const location = router.state.location;
    const around = await act({
      _tag: "fetchAround",
      around: { conversation: target, eventId: messageId, before: 25, after: 25 },
    });
    if (router.state.location !== location) return;
    void navigate({ to: "/messaging/chat", search: { c: teamRelayConversationKey(target) } });
    setJump({ key: Date.now(), groupId, messageId, page: around?.around ?? null });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the dialog store outlives this page; leaving Messaging closes whatever was open
  useEffect(() => () => openMessagingDialog(null), []);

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
    return (
      <>
        <MessagingHeader />
        {overview.error ? (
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
            <p className="p-6 text-muted-foreground text-sm">{gt`Connecting to Messaging…`}</p>
          </div>
        )}
      </>
    );
  }
  const data = overview.data;
  const groupId = conversation?._tag === "group" ? conversation.groupId : null;

  const activeJump = jump?.groupId === groupId ? jump : null;

  return (
    <div ref={root} className="@container/messaging flex min-h-0 flex-1 flex-col">
      {conversation === null ? (
        <>
          <MessagingHeader />
          <EmptyState overview={data} onDialog={setDialog} />
        </>
      ) : (
        <TeamRelayConversationPane
          key={`${teamRelayConversationKey(conversation)}:${activeJump?.key ?? 0}`}
          environmentId={environmentId}
          overview={data}
          conversation={conversation}
          isOrgAdmin={isOrgAdmin}
          jump={activeJump}
          onBack={() => {
            select(null);
            // Below md the sidebar is a sheet; going back means showing the conversation list.
            if (isMobile) setOpenMobile(true);
          }}
          onSearch={() => setDialog("search")}
          onOverviewChanged={() => overview.refresh()}
        >
          {notice && notice.groupId === groupId ? (
            <p className="border-b bg-warning-surface px-4 py-1.5 text-xs" role="status">
              {notice.text}
              <Button size="xs" variant="link" onClick={() => setNotice(null)}>
                <T context="dismiss a notice">Dismiss</T>
              </Button>
            </p>
          ) : null}
        </TeamRelayConversationPane>
      )}
      {dialog === "search" ? (
        <TeamRelaySearchDialog
          environmentId={environmentId}
          overview={data}
          currentGroupId={groupId}
          initialQuery={initialSearchQuery}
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
            setNotice(warning ? { groupId: created, text: warning } : null);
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
  readonly onDialog: (dialog: MessagingDialog) => void;
}) {
  const gt = useGT();
  const joined = overview.channels.some((channel) => channel.member);
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessagesSquareIcon />
        </EmptyMedia>
        <EmptyTitle>
          {joined ? gt`Pick a channel or conversation` : gt`Welcome to Messaging`}
        </EmptyTitle>
        <EmptyDescription>
          {joined
            ? gt`Or start something new. Everything here is kept forever.`
            : gt`Join a channel to see what your team is talking about, or start a conversation with a teammate or bot.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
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
      </EmptyContent>
    </Empty>
  );
}
