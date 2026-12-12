import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  teamRelayConversationKey,
  teamRelayThreadActionAllowed,
  type EnvironmentId,
  type TeamRelayAttachment,
  type TeamRelayChatAction,
  type TeamRelayChatHistory,
  type TeamRelayChatMessage,
  type TeamRelayChatOverview,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  HashIcon,
  InfoIcon,
  LockIcon,
  PinIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import { SHARE_LEVEL_LABELS } from "../settings/teamRelayCommon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Skeleton } from "../ui/skeleton";
import { MessagingHeader } from "./MessagingHeader";
import { TeamRelayChannelInfoDialog } from "./TeamRelayChannelDialogs";
import {
  TeamRelayComposer,
  type RelayDrafts,
  type TeamRelayComposerSubmit,
} from "./TeamRelayComposer";
import {
  TeamRelayActivityRow,
  TeamRelayMessageRow,
  type TeamRelayMessageCapabilities,
  type TeamRelayMessageHandlers,
} from "./TeamRelayMessageRow";
import { TeamRelayThreadDrawer } from "./TeamRelayThreadDrawer";
import {
  channelTimeline,
  cursorBefore,
  displayName,
  dmTitle,
  mergeConversation,
  nextReadCursor,
  pendingRequests,
  createdAt,
  saveBase64File,
} from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";

export interface TeamRelayJump {
  readonly key: number;
  readonly messageId: string;
  /** The `fetchAround` page holding the message, when the server could fetch it. */
  readonly page: TeamRelayChatHistory | null;
}

export function TeamRelayConversationPane({
  drafts,
  environmentId,
  overview,
  conversation,
  isOrgAdmin,
  jump,
  onBack,
  onSearch,
  onOverviewChanged,
  children,
}: {
  readonly drafts: RelayDrafts;
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly conversation: TeamRelayConversation;
  readonly isOrgAdmin: boolean;
  readonly jump: TeamRelayJump | null;
  readonly onBack: () => void;
  readonly onSearch: () => void;
  readonly onOverviewChanged: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const newest = useEnvironmentQuery(
    teamRelayEnvironment.chatHistory({ environmentId, input: { conversation } }),
  );
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation } }),
  );
  const fetchPage = useAtomCommand(teamRelayEnvironment.chatHistoryPage, {
    label: "Messaging history",
    reportFailure: false,
  });
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const reader = useTeamRelayChatAction(environmentId);
  const [older, setOlder] = useState<ReadonlyArray<TeamRelayChatHistory>>(
    jump?.page ? [jump.page] : [],
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [editing, setEditing] = useState<TeamRelayChatMessage | null>(null);
  const [removing, setRemoving] = useState<TeamRelayChatMessage | null>(null);
  const linkedReply = jump?.page?.messages.find((message) => message.id === jump.messageId)?.rootId;
  const [threadRoot, setThreadRoot] = useState<string | null>(linkedReply ?? null);
  const list = useRef<LegendListRef>(null);
  const [awayFromEnd, setAwayFromEnd] = useState<string | null>(null);
  const [promptMode, setPromptMode] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [holdRead, setHoldRead] = useState(false);
  const threadInvoker = useRef<HTMLElement | null>(null);
  const lastMarked = useRef<string | null>(null);

  const channel =
    conversation._tag === "group"
      ? overview.channels.find((candidate) => candidate.groupId === conversation.groupId)
      : undefined;
  const groupId = conversation._tag === "group" ? conversation.groupId : null;
  const confidential = conversation._tag === "confidential";
  const thread = channel?.kind === "t3_thread" ? channel : undefined;
  const archived = channel?.archived === true;
  const level = thread ? (thread.owner ? "full" : (thread.level ?? "view")) : null;
  const canThread = (action: Parameters<typeof teamRelayThreadActionAllowed>[1]) =>
    level !== null && teamRelayThreadActionAllowed(level, action);
  const pages = newest.data ? [newest.data, ...older] : older;
  const items = mergeConversation(pages, live.data);
  const stream = thread ? items : channelTimeline(items);
  const [boundary, setBoundary] = useState(
    () => channel?.readCursor ?? (channel?.unreadCount ? { at: 0, eventId: "" } : undefined),
  );
  const firstUnread = boundary
    ? stream.findIndex(
        (item) =>
          item.kind === "message" &&
          (item.message.createdAt > boundary.at ||
            (item.message.createdAt === boundary.at && item.id > boundary.eventId)),
      )
    : -1;
  const awayIndex = awayFromEnd ? stream.findIndex((item) => item.id === awayFromEnd) : -1;
  const newCount = awayIndex < 0 ? 0 : stream.length - awayIndex - 1;
  const replies = new Map<string, TeamRelayChatMessage[]>();
  for (const item of items) {
    if (item.kind !== "message" || !item.message.rootId || item.removed) continue;
    const group = replies.get(item.message.rootId) ?? [];
    group.push(item.message);
    replies.set(item.message.rootId, group);
  }
  const lastPage = older.at(-1) ?? newest.data;
  const hasMore = lastPage?.hasMore === true;
  const member = confidential || channel?.member === true;
  const canPost = !archived && member && (thread ? canThread("comment") : true);
  const title = confidential
    ? displayName(conversation.peer, overview.people)
    : channel?.kind === "dm"
      ? dmTitle(channel, overview)
      : (channel?.name ?? conversation.groupId);
  const channelLabel = channel && channel.kind !== "dm" ? `#${title}` : title;
  const jumpIndex = jump
    ? stream.findIndex((item) => item.id === (linkedReply ?? jump.messageId))
    : -1;
  const pinned = (channel?.pins ?? []).flatMap((id) => {
    const item = items.find((candidate) => candidate.id === id);
    return item?.kind === "message" ? [item] : [];
  });
  const plain = groupId !== null && !thread && !archived;
  const can: TeamRelayMessageCapabilities = {
    reply: plain && member,
    react: plain && member,
    edit: plain,
    pin: plain && member,
    markUnread: true,
  };
  const readCursor = holdRead || awayFromEnd ? null : nextReadCursor(items, channel?.readCursor);

  const markRead = useEffectEvent((cursor: NonNullable<typeof readCursor>) => {
    if (lastMarked.current === cursor.eventId) return;
    lastMarked.current = cursor.eventId;
    void reader.act({ _tag: "setReadCursor", conversation, cursor });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the relay's read cursor in step with the newest message this pane shows.
  useEffect(() => {
    if (readCursor !== null) markRead(readCursor);
  }, [readCursor]);

  const loadOlder = async () => {
    const oldest = items.find((item) => item.kind === "message");
    if (!hasMore || loadingOlder || !oldest || oldest.kind !== "message") return;
    setLoadingOlder(true);
    const result = await fetchPage({
      environmentId,
      input: {
        conversation,
        before: oldest.message.createdAt,
        ...(lastPage?.nextCursor ? { cursor: lastPage.nextCursor } : {}),
      },
    });
    setLoadingOlder(false);
    if (result._tag === "Success") setOlder((current) => [...current, result.value]);
  };

  const refreshing = async (input: TeamRelayChatAction) => {
    const result = await act(input);
    if (result !== null) onOverviewChanged();
    return result;
  };

  const send = async (submit: TeamRelayComposerSubmit, rootId?: string, alsoToChannel = false) => {
    setHoldRead(false);
    let input: TeamRelayChatAction;
    if (editing !== null && groupId !== null && rootId === undefined) {
      input = {
        _tag: "edit",
        groupId,
        eventId: editing.id,
        content: submit.content,
        clientOperationId: submit.clientOperationId,
      };
    } else if (conversation._tag === "confidential") {
      input = {
        _tag: "sendConfidential",
        peer: conversation.peer,
        content: submit.content,
        clientOperationId: submit.clientOperationId,
      };
    } else if (thread && promptMode) {
      input = {
        _tag: "threadAction",
        groupId: conversation.groupId,
        action: "send_prompt",
        text: submit.content,
      };
    } else {
      input = {
        _tag: "post",
        groupId: conversation.groupId,
        content: submit.content,
        clientOperationId: submit.clientOperationId,
        ...(submit.attachments.length > 0 ? { attachments: submit.attachments } : {}),
        ...(submit.mentions.length > 0 ? { mentions: submit.mentions } : {}),
        ...(rootId !== undefined ? { rootId } : {}),
        ...(rootId !== undefined && alsoToChannel ? { alsoToChannel: true } : {}),
      };
    }
    const ok = (await act(input)) !== null;
    if (ok && rootId === undefined) setEditing(null);
    return ok;
  };

  const download = async (attachment: TeamRelayAttachment) => {
    const result = await act({ _tag: "download", sha256: attachment.sha256 });
    if (result?.file) saveBase64File(attachment.name, result.file.mime, result.file.dataBase64);
  };

  const closeThread = () => {
    setThreadRoot(null);
    const invoker = threadInvoker.current;
    threadInvoker.current = null;
    requestAnimationFrame(() => invoker?.isConnected && invoker.focus());
  };

  const handlers: TeamRelayMessageHandlers = {
    messageLink: (message) => {
      const location = router.buildLocation({
        to: "/messaging/chat",
        search: { c: teamRelayConversationKey(conversation), m: message.id },
      });
      return new URL(router.history.createHref(location.publicHref), window.location.href).href;
    },
    onReply: (messageId, invoker) => {
      threadInvoker.current = invoker;
      setThreadRoot(messageId);
    },
    onEdit: (message) => {
      setThreadRoot(null);
      setEditing(message);
    },
    onRemove: (message) => setRemoving(message),
    onReact: (message, emoji, mine) => {
      if (groupId === null) return;
      void act(
        mine?.myEventId
          ? { _tag: "delete", groupId, eventId: mine.myEventId }
          : { _tag: "react", groupId, eventId: message.id, author: message.author, emoji },
      );
    },
    onPin: (message, pin) => {
      if (groupId !== null)
        void refreshing({ _tag: "pin", groupId, eventId: message.id, pinned: pin });
    },
    onMarkUnread: (messageId) => {
      setHoldRead(true);
      lastMarked.current = null;
      const cursor = cursorBefore(items, messageId);
      setBoundary(cursor ?? { at: 0, eventId: "" });
      void refreshing({
        _tag: "setReadCursor",
        conversation,
        cursor,
      });
    },
    onDownload: (attachment) => void download(attachment),
    onAnswer: (approval, decision) =>
      void act({
        _tag: "threadAction",
        groupId: approval.groupId,
        action: "answer_approval",
        requestId: approval.requestId,
        decision,
      }),
    onOpenThread: (botThreadId) =>
      void navigate({
        to: "/messaging/chat",
        search: { c: teamRelayConversationKey({ _tag: "group", groupId: botThreadId }) },
      }),
  };

  const editLast = () => {
    for (let index = stream.length - 1; index >= 0; index -= 1) {
      const item = stream[index]!;
      if (item.kind === "message" && item.message.author === overview.me && !item.removed) {
        setEditing(item.message);
        return;
      }
    }
  };

  const requests = thread ? pendingRequests(items) : [];

  const header = (
    <MessagingHeader
      title={title}
      icon={
        <>
          <Button
            size="icon-sm"
            variant="ghost"
            className="md:hidden"
            aria-label={gt`Back to conversations`}
            onClick={onBack}
          >
            <ArrowLeftIcon />
          </Button>
          {confidential ? (
            <LockIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
          ) : channel?.kind === "dm" ? (
            <UsersIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
          ) : (
            <HashIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
          )}
        </>
      }
    >
      {confidential ? (
        <Badge variant="outline" className="hidden @md/messaging:inline-flex">
          <T>End-to-end encrypted</T>
        </Badge>
      ) : (
        <Badge variant="outline" className="hidden @md/messaging:inline-flex">
          <T>Keep forever</T>
        </Badge>
      )}
      {archived ? (
        <Badge variant="outline">
          <ArchiveIcon aria-hidden />
          <T context="channel state">Archived</T>
        </Badge>
      ) : null}
      {level ? <Badge variant="outline">{messages(SHARE_LEVEL_LABELS[level])}</Badge> : null}
      {channel?.about ? (
        <span className="hidden min-w-0 truncate text-muted-foreground text-xs @2xl/messaging:inline">
          {channel.about}
        </span>
      ) : null}
      <div className="flex-1" />
      {thread && canThread("interrupt") ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void act({ _tag: "threadAction", groupId: thread.groupId, action: "interrupt" })
          }
        >
          <T context="stop the running agent">Stop</T>
        </Button>
      ) : null}
      {channel && channel.kind === "public" && !channel.member && !archived ? (
        <Button
          size="xs"
          disabled={busy}
          onClick={() => void refreshing({ _tag: "join", groupId: channel.groupId })}
        >
          <T context="join a chat channel">Join</T>
        </Button>
      ) : null}
      {!confidential ? (
        <Button size="icon-sm" variant="ghost" aria-label={gt`Search Messaging`} onClick={onSearch}>
          <SearchIcon />
        </Button>
      ) : null}
      {channel && channel.kind !== "t3_thread" && (channel.pins?.length ?? 0) > 0 ? (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                size="sm"
                variant="ghost"
                aria-label={gt`Pinned messages (${{ count: channel.pins?.length ?? 0 }})`}
              />
            }
          >
            <PinIcon />
            <span aria-hidden>{channel.pins?.length ?? 0}</span>
          </PopoverTrigger>
          <PopoverPopup align="end" className="w-80">
            <div className="grid gap-2">
              <p className="font-medium text-sm">
                <T>Pinned messages</T>
              </p>
              {pinned.length === 0 ? (
                <p className="text-muted-foreground text-xs">
                  {gt`The pinned messages aren't loaded yet. Scroll back to find them.`}
                </p>
              ) : (
                pinned.map((item) => (
                  <div key={item.id} className="grid gap-0.5 rounded-md border px-2 py-1.5">
                    <span className="text-muted-foreground text-xs">
                      {displayName(item.message.author, overview.people)}
                    </span>
                    <span className="line-clamp-3 text-sm">
                      {item.removed ? gt`This message was removed.` : item.message.content}
                    </span>
                  </div>
                ))
              )}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
      {channel ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Channel details`}
          onClick={() => setInfoOpen(true)}
        >
          <InfoIcon />
        </Button>
      ) : null}
    </MessagingHeader>
  );

  const [today, setToday] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh calendar labels at local midnight, including across DST changes.
  useEffect(() => {
    const midnight = new Date(today);
    midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(
      () => setToday(new Date()),
      Math.max(0, midnight.getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [today]);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        '[role="dialog"],[role="alertdialog"],[role="menu"],[data-slot$="popup"]',
      )
    )
      return;
    if (threadRoot) {
      closeThread();
      return;
    }
    setHoldRead(false);
    setBoundary(undefined);
    const cursor = nextReadCursor(items, holdRead ? undefined : channel?.readCursor);
    if (cursor) markRead(cursor);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape also works immediately after selecting a channel from the sidebar.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => escape(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const body = (
    <div
      {...workspaceAreaProps("conversation", 1)}
      data-chat-canvas
      className="relative flex min-h-0 min-w-0 flex-1"
    >
      <section
        aria-label={title}
        className={cn(
          "@container/pane flex min-h-0 min-w-0 flex-1 flex-col",
          threadRoot && "invisible absolute inset-0 @3xl/messaging:visible @3xl/messaging:static",
        )}
      >
        {channel?.kind === "dm" ? (
          <p className="border-b bg-muted/40 px-4 py-1.5 text-muted-foreground text-xs">
            {gt`Your org can read standard DMs. Messages are kept forever and legal holds apply.`}
          </p>
        ) : null}
        {jump && jumpIndex === -1 ? (
          <p
            className="border-b bg-muted/40 px-4 py-1.5 text-muted-foreground text-xs"
            role="status"
          >
            {gt`That message is further back. Scroll up to find it.`}
          </p>
        ) : null}
        <div className="relative min-h-0 flex-1">
          {newest.isPending && newest.data === null ? (
            <div className="grid gap-4 p-4" aria-busy="true" aria-label={gt`Loading messages`}>
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="grid gap-1.5">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ))}
            </div>
          ) : newest.error && newest.data === null ? (
            <div className="grid justify-items-start gap-2 p-4" role="alert">
              <p className="text-destructive text-sm">{newest.error}</p>
              <Button size="xs" variant="outline" onClick={() => newest.refresh()}>
                <T>Try again</T>
              </Button>
            </div>
          ) : stream.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center">
              <p className="font-medium text-sm">
                {channel && channel.kind !== "dm"
                  ? gt`This is the start of ${{ channel: channelLabel }}.`
                  : gt`No messages yet.`}
              </p>
              <p className="text-muted-foreground text-sm">
                {canPost ? gt`Say hello. Type @ to mention someone or a bot.` : null}
              </p>
            </div>
          ) : (
            <>
              <LegendList
                ref={list}
                onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
                  const away = contentSize.height - contentOffset.y - layoutMeasurement.height > 64;
                  if (away !== (awayFromEnd !== null))
                    setAwayFromEnd(away ? stream.at(-1)!.id : null);
                }}
                data={stream}
                keyExtractor={(item) => item.id}
                estimatedItemSize={56}
                alignItemsAtEnd
                maintainScrollAtEnd
                maintainVisibleContentPosition
                initialScrollIndex={jumpIndex >= 0 ? jumpIndex : stream.length - 1}
                onStartReached={() => void loadOlder()}
                tabIndex={-1}
                data-workspace-focus-default
                showsHorizontalScrollIndicator={false}
                className="messages-timeline-scroll scrollbar-gutter-both h-full min-h-0 overscroll-y-contain [overflow-anchor:none]"
                aria-label={gt`Messages`}
                ListHeaderComponent={
                  loadingOlder ? (
                    <p
                      className="px-4 py-2 text-center text-muted-foreground text-xs"
                      role="status"
                    >
                      {gt`Loading older messages…`}
                    </p>
                  ) : null
                }
                renderItem={({ item, index }) => {
                  const previous = stream[index - 1];
                  const date = new Date(createdAt(item) * 1000);
                  const day = date.toDateString();
                  const divider =
                    !previous || day !== new Date(createdAt(previous) * 1000).toDateString();
                  const unread = index === firstUnread;
                  const compact =
                    !divider &&
                    !unread &&
                    previous?.kind === "message" &&
                    item.kind === "message" &&
                    !previous.removed &&
                    !item.removed &&
                    previous.message.author === item.message.author &&
                    item.message.createdAt - previous.message.createdAt <= 300;
                  const responses = replies.get(item.id);
                  return (
                    <div className="messages-timeline-row-frame" data-timeline-row-kind={item.kind}>
                      <div className="chat-content-lane">
                        {divider && (
                          <div className="my-2 flex items-center gap-3 px-4 font-medium text-muted-foreground text-xs">
                            <span className="h-px flex-1 bg-border" />
                            {day === today.toDateString()
                              ? gt`Today`
                              : day === yesterday.toDateString()
                                ? gt`Yesterday`
                                : date.toLocaleDateString(undefined, { dateStyle: "long" })}
                            <span className="h-px flex-1 bg-border" />
                          </div>
                        )}
                        {unread && (
                          <div className="flex items-center gap-2 px-4 py-1 font-medium text-primary text-xs">
                            <span className="h-px flex-1 bg-primary/50" />
                            {gt`New messages`}
                          </div>
                        )}
                        {item.kind === "activity" ? (
                          <TeamRelayActivityRow entry={item.entry} />
                        ) : (
                          <TeamRelayMessageRow
                            item={item}
                            compact={compact}
                            overview={overview}
                            recentReplies={responses?.slice(-3)}
                            replyCount={
                              item.message.rootId
                                ? null
                                : Math.max(item.message.replyCount ?? 0, responses?.length ?? 0)
                            }
                            can={can}
                            handlers={handlers}
                            highlighted={jump?.messageId === item.id}
                            busy={busy}
                          />
                        )}
                      </div>
                    </div>
                  );
                }}
              />
              {awayFromEnd && (
                <div className="absolute inset-x-0 bottom-3 z-20 mx-auto w-fit">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void list.current?.scrollToEnd({ animated: false })}
                  >
                    <ArrowDownIcon />
                    {newCount > 0 ? (
                      <>
                        <Badge size="sm">{newCount}</Badge>
                        {gt`New messages`}
                      </>
                    ) : (
                      gt`Jump to latest`
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
        {requests.length > 0 && canThread("answer_approval") ? (
          <div className="grid gap-1 border-t px-4 py-2">
            {requests.map((request) => (
              <div key={request.requestId} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1">{gt`The agent is waiting for approval (${{ kind: request.kind }}).`}</span>
                {(["accept", "decline"] as const).map((decision) => (
                  <Button
                    key={decision}
                    size="xs"
                    variant={decision === "accept" ? "default" : "outline"}
                    disabled={busy}
                    onClick={() =>
                      void act({
                        _tag: "threadAction",
                        groupId: thread!.groupId,
                        action: "answer_approval",
                        requestId: request.requestId,
                        decision,
                      })
                    }
                  >
                    {decision === "accept" ? gt`Approve` : gt`Decline`}
                  </Button>
                ))}
              </div>
            ))}
          </div>
        ) : null}
        <div className="chat-composer-lane w-full pt-2 pb-3">
          <div className="chat-content-lane">
            {archived ? (
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
                <ArchiveIcon aria-hidden className="size-4" />
                <span className="flex-1">{gt`This channel is archived. Its history is kept forever and can't be changed.`}</span>
                {isOrgAdmin ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void refreshing({ _tag: "restoreChannel", groupId: groupId! })}
                  >
                    <T>Restore channel</T>
                  </Button>
                ) : null}
              </div>
            ) : !member ? (
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
                <span className="flex-1">{gt`Join ${{ channel: channelLabel }} to post here.`}</span>
                {channel?.kind === "public" ? (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => void refreshing({ _tag: "join", groupId: channel.groupId })}
                  >
                    <T context="join a chat channel">Join</T>
                  </Button>
                ) : null}
              </div>
            ) : !canPost ? (
              <p className="text-muted-foreground text-xs">{gt`Your level lets you read this thread only.`}</p>
            ) : (
              <>
                <TeamRelayComposer
                  key={editing?.id ?? "new"}
                  banner={
                    editing !== null ? (
                      <div className="flex px-2 items-center gap-2 text-muted-foreground text-xs">
                        <T>Editing a message. Others see it marked edited; the original is kept.</T>
                        <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
                          <T>Cancel</T>
                        </Button>
                      </div>
                    ) : null
                  }
                  drafts={drafts}
                  draftKey={
                    editing
                      ? null
                      : JSON.stringify([
                          environmentId,
                          overview.me,
                          teamRelayConversationKey(conversation),
                        ])
                  }
                  environmentId={environmentId}
                  overview={overview}
                  groupId={groupId}
                  channelName={channelLabel}
                  members={channel?.members ?? []}
                  initialDraft={editing?.content ?? ""}
                  autoFocus={editing !== null}
                  label={
                    promptMode ? gt`Prompt for the agent` : gt`Message ${{ channel: channelLabel }}`
                  }
                  placeholder={
                    confidential
                      ? gt`Confidential message`
                      : promptMode
                        ? gt`Ask the agent…`
                        : gt`Message ${{ channel: channelLabel }}`
                  }
                  submitLabel={editing !== null ? gt`Save` : gt`Send`}
                  allowAttachments={plain && editing === null}
                  allowMentions={plain && !promptMode && editing === null}
                  busy={busy}
                  onSubmit={(submit) => send(submit)}
                  onEditLast={plain ? editLast : undefined}
                  onEscape={editing !== null ? () => setEditing(null) : undefined}
                  extra={
                    thread && canThread("send_prompt") ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={promptMode ? "default" : "outline"}
                        aria-pressed={promptMode}
                        onClick={() => setPromptMode(!promptMode)}
                      >
                        {promptMode ? gt`Prompt` : gt`Comment`}
                      </Button>
                    ) : null
                  }
                />
                {confidential ? (
                  <p className="mt-1 text-muted-foreground text-xs">
                    {gt`Only you and this person can read it. Files, threads and reactions aren't available in confidential DMs.`}
                  </p>
                ) : null}
              </>
            )}
            {failure ? (
              <p className="mt-1 text-destructive text-xs" role="alert">
                {failure}
              </p>
            ) : null}
          </div>
        </div>
      </section>
      {threadRoot !== null && groupId !== null ? (
        <TeamRelayThreadDrawer
          key={threadRoot}
          drafts={drafts}
          environmentId={environmentId}
          overview={overview}
          groupId={groupId}
          channelName={channelLabel}
          members={channel?.members ?? []}
          highlightedId={jump?.messageId}
          rootId={threadRoot}
          items={items}
          can={can}
          handlers={handlers}
          canWrite={canPost}
          busy={busy}
          onPost={(submit, alsoToChannel) => send(submit, threadRoot, alsoToChannel)}
          onClose={closeThread}
        />
      ) : null}
      {infoOpen && channel ? (
        <TeamRelayChannelInfoDialog
          environmentId={environmentId}
          overview={overview}
          channel={channel}
          isOrgAdmin={isOrgAdmin}
          onClose={() => setInfoOpen(false)}
          onChanged={onOverviewChanged}
          onLeft={() => {
            setInfoOpen(false);
            onBack();
          }}
        />
      ) : null}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove this message?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                It disappears for everyone else. Messages are kept forever, so your org keeps the
                original for its records.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const message = removing;
                setRemoving(null);
                if (message && groupId !== null)
                  void act({ _tag: "delete", groupId, eventId: message.id });
              }}
            >
              <T context="verb, remove a message from view">Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
  return (
    <>
      {header}
      {children}
      {body}
    </>
  );
}
