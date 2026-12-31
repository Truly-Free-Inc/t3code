import { useRecentPing } from "./PingFindSheet";
import { HuddleStatus, PreviewSetting, PingSummaryPanel } from "./PingContent";
import { phoneInboxRows } from "@t3tools/client-runtime/state/ping-mobile-sidebar";
import { pingGroupTargets } from "@t3tools/client-runtime/state/ping-mentions";
import { usePingKeys, PingViewSheet, type ViewName } from "./PingKeys";
import { PingControls } from "./PingControls";
import { pingRepliesOnly } from "@t3tools/client-runtime/state/ping-emoji";
import { PingBookmarks } from "./PingBookmarks";
import {
  PingFiles,
  PingPins,
  PingTabs,
  useFileMessage,
  usePingTransfer,
  usePinMessage,
  type PingTab,
} from "./PingFiles";
import { useAtomValue } from "@effect/atom-react";
import { ThreadFollow } from "./PingInbox";
import { usePingSidebar } from "./usePingSidebar";
import { groupPingRows, pingActivity, draftId } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  channelTimeline,
  displayName,
  markUnreadAction,
  mergeConversation,
  messageAvatars,
  newClientOperationId,
  parseConversationKey,
  pingInbox,
  reactionToggleAction,
  readCursorAction,
  startsMessageRun,
  threadReplyCount,
  threadTimeline,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import {
  formatQuoteReply,
  messagingMessageLink,
  type ForwardDestination,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import { personPresence } from "@t3tools/client-runtime/state/team-relay-presence";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type TeamRelayAttachment,
  type TeamRelayChatAction,
  type TeamRelayChatHistory,
  type TeamRelayChatMessage,
  type TeamRelayChatOverview,
  type TeamRelayChatSearchHit,
  type TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { File, Paths } from "expo-file-system";
import { LegendList } from "@legendapp/list/react-native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenEmptyState } from "../../components/ui/ScreenEmptyState";
import { Notice } from "../../components/ui/Notice";
import { Toast } from "../../components/ui/Toast";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { shareFileFromSource } from "../../lib/shareFileFromSource";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { MessagingComposer } from "./MessagingComposer";
import {
  MessagingConversationBar,
  TypingStrip,
  usePresenceClock,
} from "./MessagingConversationHeader";
import {
  ConversationSettingsSheet,
  useConfirmDelete,
  ForwardPickerSheet,
  MessageActionSheet,
} from "./MessagingConversationSheets";
import { MessageRow, usePingKeywords } from "./MessagingMessageRow";
import { useMessageSaves } from "./usePingMessages";
import {
  chatFailure,
  teamRelayEnvironment,
  usePingFeatures,
  useTruSphereCards,
} from "./messagingState";
import { SharedThreadScreen } from "../sharedThread/SharedThreadScreen";
import { SwipeToThreadRow } from "./SwipeToThreadRow";

export type MessagingConversationParams = {
  readonly environmentId: string;
  readonly conversationKey: string;
  /** A thread's first message: the screen shows that thread. */
  readonly thread?: string;
};

export function MessagingConversationRouteScreen({
  route,
}: StaticScreenProps<MessagingConversationParams>) {
  const gt = useGT();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const conversation = parseConversationKey(route.params.conversationKey);
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
  );
  if (conversation === null) {
    return (
      <ScreenEmptyState
        title={gt`Conversation not found`}
        detail={gt`This link doesn't point to a conversation.`}
      />
    );
  }
  if (overview.data === null) {
    return overview.error === null ? null : (
      <ScreenEmptyState title={gt`Ping is unavailable`} detail={overview.error} />
    );
  }
  const sharedThread =
    conversation._tag === "group"
      ? overview.data.channels.find(
          (channel) => channel.groupId === conversation.groupId && channel.kind === "t3_thread",
        )
      : undefined;
  // Links, notifications and Ping's cards name a shared thread by its conversation too.
  if (sharedThread !== undefined) {
    return (
      <SharedThreadScreen
        key={sharedThread.groupId}
        environmentId={environmentId}
        overview={overview.data}
        channel={sharedThread}
      />
    );
  }
  return (
    <Conversation
      key={JSON.stringify([
        environmentId,
        overview.data.me,
        route.params.conversationKey,
        route.params.thread,
      ])}
      environmentId={environmentId}
      conversationKey={route.params.conversationKey}
      conversation={conversation}
      overview={overview.data}
      rootId={route.params.thread ?? null}
    />
  );
}

function Conversation(props: {
  readonly environmentId: EnvironmentId;
  readonly conversationKey: string;
  readonly conversation: TeamRelayConversation;
  readonly overview: TeamRelayChatOverview;
  readonly rootId: string | null;
}) {
  const { environmentId, conversation, overview, rootId } = props;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const on = usePingFeatures(environmentId);
  const { prefs, scope, pin, mute, synced, layout } = usePingSidebar(environmentId, overview);
  const activity = useAtomValue(pingActivity(scope));
  const id = draftId(props.conversationKey, rootId);
  const historyInput = {
    conversation,
    ...(rootId !== null ? { threadRootId: rootId } : {}),
  };
  const newest = useEnvironmentQuery(
    teamRelayEnvironment.chatHistory({ environmentId, input: historyInput }),
  );
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation } }),
  );
  const fetchPage = useAtomCommand(teamRelayEnvironment.chatHistoryPage, {
    label: "Messaging history",
    reportFailure: false,
  });
  const act = useAtomCommand(teamRelayEnvironment.chatAction, {
    label: "Messaging",
    reportFailure: false,
  });
  const [older, setOlder] = useState<ReadonlyArray<TeamRelayChatHistory>>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuMessage, setMenuMessage] = useState<TeamRelayChatMessage | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<TeamRelayChatMessage | null>(null);
  const [replyingTo, setReplyingTo] = useState<TeamRelayChatMessage | null>(null);
  const [editing, setEditing] = useState<TeamRelayChatMessage | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const lastReadSent = useRef<string | null>(null);
  const lastTypedSent = useRef(0);
  const forwarding = useRef(false);
  /** One id per message and destination, so trying again can't post it twice. */
  const forwardOperations = useRef(new Map<string, string>());
  const presenceNow = usePresenceClock();
  const cards = useTruSphereCards(environmentId, overview.people);
  const avatarOf = messageAvatars(overview.people, cards);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the transient action toast after 2 seconds.
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 2000);
    return () => clearTimeout(timer);
  }, [toast]);

  const channel =
    conversation._tag === "group"
      ? overview.channels.find((candidate) => candidate.groupId === conversation.groupId)
      : undefined;
  const groupId = conversation._tag === "group" ? conversation.groupId : null;
  const [openedAt] = useState(channel?.readCursor);
  const [selectedTab, selectTab] = useState<PingTab>("messages");
  const files = !!groupId && on("files");
  const tabs = files && !rootId;
  const tab = tabs ? selectedTab : "messages";
  const [view, setView] = useState<ViewName | null>(null);
  const [typing, setTyping] = useState(false);
  const [searchText, setSearchText] = useState("");
  const canSearch = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const advanced = canSearch && !!groupId && on("search");
  useRecentPing(scope, props.conversationKey, on("search"));
  const status = useEnvironmentQuery(
    on("channelAdmin") || on("emoji") || on("slashCommands")
      ? teamRelayEnvironment.status({ environmentId, input: {} })
      : null,
  );
  const role = status.data?.identity?.orgRole;
  const orgAdmin = role === "super_admin" || role === "admin";
  const groups = on("mentions")
    ? pingGroupTargets({ overview, channel, presence: live.data?.presence, now: presenceNow })
    : [];
  const { savedIds, toggleSave, setReminder, readDraftKeys } = useMessageSaves(
    environmentId,
    overview,
    props.conversationKey,
    setToast,
    setFailure,
  );

  usePingKeys(
    environmentId,
    !!(
      view ||
      typing ||
      settingsOpen ||
      menuMessage ||
      forwardingMessage ||
      rootId ||
      editing ||
      tab !== "messages"
    ),
    props.conversationKey,
    () => {
      const rows = pingInbox(
        overview,
        live.data,
        presenceNow,
        prefs,
        "",
        gt`You`,
        gt`Attachment`,
        cards,
      ).flatMap((s) => s.rows);
      return groupPingRows(
        synced ? phoneInboxRows(overview, rows, live.data?.pings, props.conversationKey) : rows,
        layout,
        {
          searching: false,
          selected: props.conversationKey,
          view: synced
            ? {
                settings: synced.settings,
                activityKnown: !!overview.activityKnown,
                now: presenceNow,
                drafts: readDraftKeys(),
              }
            : undefined,
        },
      );
    },
    setView,
  );
  const repliesOnly = on("channelAdmin") && pingRepliesOnly(channel);
  const canPin =
    useAtomValue(teamRelayEnvironment.pingPinsSet.permissionAtom(environmentId)) &&
    files &&
    !!channel?.member &&
    !channel.archived &&
    !repliesOnly;
  const setPin = usePinMessage(environmentId);
  const transfer = usePingTransfer(environmentId);
  const fileMessage = useFileMessage(environmentId, (conversationKey, thread) =>
    navigation.dispatch(
      StackActions.push("MessagingConversation", { environmentId, conversationKey, thread }),
    ),
  );
  const confidential = conversation._tag === "confidential";
  const keywords = usePingKeywords(environmentId, on("notifications") && !confidential);
  const conversationKind = confidential ? ("confidential" as const) : (channel?.kind ?? "public");
  const pages = newest.data ? [newest.data, ...older] : older;
  const items = mergeConversation(pages, live.data);
  const lastPage = older.at(-1) ?? newest.data;
  const otherDmMembers =
    channel?.kind === "dm" ? channel.members.filter((member) => member !== overview.me) : [];
  const peerPubkey = confidential
    ? conversation.peer
    : otherDmMembers.length === 1
      ? (otherDmMembers[0] ?? null)
      : null;
  const peerPresence =
    peerPubkey === null
      ? null
      : personPresence(peerPubkey, overview.people, live.data?.presence, presenceNow);
  const title = confidential
    ? displayName(conversation.peer, overview.people)
    : channel?.kind === "dm"
      ? otherDmMembers.map((member) => displayName(member, overview.people)).join(", ")
      : (channel?.name ?? "");

  const run = async (input: TeamRelayChatAction, fallback: string) => {
    setFailure(null);
    setBusy(true);
    const result = await act({ environmentId, input });
    setBusy(false);
    const error = chatFailure(result, fallback);
    if (error !== null) setFailure(error);
    return result._tag === "Success" ? result.value : null;
  };

  const focused = useIsFocused();
  const read =
    tab !== "messages" || (on("threads") && (rootId || !focused)) || view
      ? null
      : readCursorAction({ conversation, items, me: overview.me, channel });
  const readKey = read?._tag === "setReadCursor" ? (read.cursor?.eventId ?? null) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the read cursor lives on the relay; opening a conversation moves it there.
  useEffect(() => {
    if (read === null || readKey === null || lastReadSent.current === readKey) return;
    lastReadSent.current = readKey;
    void act({ environmentId, input: read });
  }, [act, environmentId, lastReadSent, read, readKey]);

  const loadOlder = async () => {
    const oldest = items.find((item) => item.kind === "message" && item.message.id !== rootId);
    const result = await fetchPage({
      environmentId,
      input: {
        ...historyInput,
        ...(oldest?.kind === "message" ? { before: oldest.message.createdAt } : {}),
        ...(lastPage?.nextCursor ? { cursor: lastPage.nextCursor } : {}),
      },
    });
    if (result._tag === "Success") setOlder((pagesSoFar) => [...pagesSoFar, result.value]);
    else setFailure(gt`Couldn't load earlier messages.`);
  };

  const download = async (attachment: TeamRelayAttachment) => {
    if (files) return transfer.download(attachment);
    const result = await run(
      { _tag: "download", sha256: attachment.sha256 },
      gt`Couldn't download the file.`,
    );
    if (result?.file === undefined) return;
    const name = attachment.name.replaceAll(/[/\\]/g, "_");
    const file = new File(Paths.cache, "messaging", attachment.sha256.slice(0, 16), name);
    file.create({ intermediates: true, overwrite: true });
    await file.write(result.file.dataBase64, { encoding: "base64" });
    await shareFileFromSource(file.uri, { mimeType: result.file.mime }, "messaging-attachment");
  };

  const openThread = (messageId: string) => {
    const item = items.find((item) => item.id === messageId);
    if (!on("threads"))
      activity.visitThread(
        props.conversationKey,
        messageId,
        item?.kind === "message" ? item.message.content : "",
      );
    navigation.dispatch(
      StackActions.push("MessagingConversation", {
        environmentId,
        conversationKey: props.conversationKey,
        thread: messageId,
      }),
    );
  };
  const searchConversation = async (
    query: string,
  ): Promise<ReadonlyArray<TeamRelayChatSearchHit>> => {
    if (groupId === null) {
      const lower = query.toLowerCase();
      return items.flatMap((item) =>
        item.kind === "message" && item.message.content.toLowerCase().includes(lower)
          ? [{ groupId: props.conversationKey, message: item.message }]
          : [],
      );
    }
    const result = await act({
      environmentId,
      input: { _tag: "search", search: { query, groupIds: [groupId], limit: 50 } },
    });
    const error = chatFailure(result, gt`Couldn't search messages.`);
    if (error !== null) setFailure(error);
    return result._tag === "Success" ? (result.value.found ?? []) : [];
  };

  const forwardTo = async (destination: ForwardDestination) => {
    if (forwardingMessage === null || groupId === null) return;
    let targetGroupId: string | undefined;
    if (destination._tag === "conversation") {
      targetGroupId = destination.channel.groupId;
    } else {
      const started = await run(
        { _tag: "startDm", people: [destination.person.pubkey] },
        gt`Couldn't start direct message.`,
      );
      targetGroupId = started?.groupId;
    }
    if (targetGroupId === undefined) return;
    const forwardKey = `${forwardingMessage.id}:${targetGroupId}`;
    const operation = forwardOperations.current.get(forwardKey) ?? newClientOperationId();
    forwardOperations.current.set(forwardKey, operation);
    const done = await run(
      {
        _tag: "forward",
        sourceGroupId: groupId,
        eventId: forwardingMessage.id,
        groupId: targetGroupId,
        clientOperationId: operation,
      },
      gt`Couldn't forward the message.`,
    );
    if (done !== null) {
      forwardOperations.current.delete(forwardKey);
      setForwardingMessage(null);
      setToast(gt`Forwarded`);
    }
  };

  const copyMessageText = async (message: TeamRelayChatMessage) => {
    if (await tryCopyTextWithHaptic(message.content, { target: "message" })) setToast(gt`Copied`);
  };

  const copyMessageLink = async (message: TeamRelayChatMessage) => {
    const link = messagingMessageLink({
      environmentId,
      conversationKey: props.conversationKey,
      messageId: message.id,
      rootId,
    });
    if (await tryCopyTextWithHaptic(link, { target: "message link" })) setToast(gt`Link copied`);
  };

  const confirmDelete = useConfirmDelete(groupId, run);
  const shown =
    rootId === null
      ? channelTimeline(items).filter((item) => item.kind === "message")
      : threadTimeline(items, rootId).map((message) => ({
          kind: "message" as const,
          id: message.id,
          message,
        }));
  const readOnly = channel?.archived === true;
  const mustJoin = channel !== undefined && !channel.member;
  const onTyping =
    groupId !== null && !readOnly && !mustJoin
      ? () => {
          const now = Date.now();
          if (now - lastTypedSent.current < 3000) return;
          lastTypedSent.current = now;
          void act({ environmentId, input: { _tag: "typing", groupId } });
        }
      : undefined;

  return (
    // The bottom inset is the home indicator's, which the keyboard covers.
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={-insets.bottom}
      style={{ flex: 1 }}
    >
      <View className="flex-1 bg-background">
        {view ? (
          <PingViewSheet
            environmentId={environmentId}
            overview={overview}
            live={live.data}
            view={view}
            groupId={groupId}
            query={searchText}
            close={() => {
              setView(null);
              setSearchText("");
            }}
          />
        ) : null}
        <MessagingConversationBar
          title={title}
          presence={peerPresence}
          picture={peerPubkey === null ? undefined : avatarOf(peerPubkey).picture}
          inThread={rootId !== null}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {on("huddles") && groupId ? (
          <HuddleStatus environmentId={environmentId} groupId={groupId} overview={overview} />
        ) : null}
        {on("threads") && groupId && rootId ? (
          <ThreadFollow
            environmentId={environmentId}
            overview={overview}
            groupId={groupId}
            rootId={rootId}
            messages={shown.map((i) => i.message)}
          />
        ) : null}
        {tabs ? <PingTabs tab={tab} select={selectTab} count={channel?.pins?.length ?? 0} /> : null}
        {tab !== "messages" && groupId ? (
          <View className="flex-1" style={{ paddingBottom: insets.bottom }}>
            {tab === "bookmarks" ? (
              <PingBookmarks
                environmentId={environmentId}
                groupId={groupId}
                version={live.data?.pingBookmarksVersion}
                editable={!!channel?.member && !readOnly && !repliesOnly}
              />
            ) : tab === "pins" ? (
              <PingPins
                environmentId={environmentId}
                groupId={groupId}
                overview={overview}
                live={live.data}
                canPin={canPin}
                open={(_, root) => openThread(root)}
              />
            ) : (
              <PingFiles
                key={tab}
                environmentId={environmentId}
                groupId={groupId}
                overview={overview}
                live={live.data}
                links={tab === "links"}
                open={fileMessage}
              />
            )}
          </View>
        ) : null}
        <View style={{ flex: 1, display: tab === "messages" ? "flex" : "none" }}>
          {shown.length === 0 && newest.data === null ? (
            <View className="flex-1" />
          ) : (
            <LegendList
              data={shown}
              extraData={{ overview, prefs, items, busy, readOnly, mustJoin }}
              keyExtractor={(item) => item.id}
              estimatedItemSize={72}
              style={{ flex: 1 }}
              contentInsetAdjustmentBehavior="automatic"
              contentContainerStyle={{ paddingBottom: 16 }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              renderScrollComponent={NativeScrollView}
              recycleItems={false}
              initialScrollAtEnd
              maintainScrollAtEnd
              maintainVisibleContentPosition
              ListHeaderComponent={
                <>
                  {lastPage?.hasMore ? (
                    <View className="items-center py-3">
                      <Button
                        label={gt`Load earlier`}
                        tone="text"
                        size="compact"
                        onPress={() => void loadOlder()}
                      />
                    </View>
                  ) : null}
                  {confidential ? (
                    <Text className="px-5 py-2 text-xs text-foreground-muted">
                      {gt`End-to-end encrypted. Only you and this person can read it.`}
                    </Text>
                  ) : null}
                </>
              }
              ListEmptyComponent={
                <Text className="px-5 py-6 text-center text-sm text-foreground-muted">
                  {gt`No messages yet.`}
                </Text>
              }
              renderItem={({ item, index }) => (
                <SwipeToThreadRow
                  enabled={groupId !== null && rootId === null && !readOnly}
                  onSwipeToThread={() => openThread(item.message.id)}
                >
                  <MessageRow
                    keywords={keywords}
                    previewGroup={
                      focused && tab === "messages" && on("linkPreviews") ? groupId : null
                    }
                    environmentId={environmentId}
                    actionsEnabled={!!groupId && !readOnly && !mustJoin && !busy}
                    onPick={(button) => {
                      if (groupId)
                        void run(
                          { _tag: "botAction", groupId, eventId: item.id, button },
                          gt`Couldn't send your choice.`,
                        );
                    }}
                    message={item.message}
                    overview={overview}
                    avatar={avatarOf(item.message.author)}
                    startsRun={startsMessageRun(
                      shown[index - 1]?.message,
                      item.message,
                      overview.people,
                    )}
                    replies={
                      rootId === null && groupId !== null
                        ? threadReplyCount(items, item.message)
                        : 0
                    }
                    saved={savedIds.has(item.message.id)}
                    onLongPress={() => {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
                        () => undefined,
                      );
                      setMenuMessage(item.message);
                    }}
                    onOpenThread={() => openThread(item.message.id)}
                    onDownload={(attachment) => void download(attachment)}
                    onAnswer={(decision) => {
                      const approval = item.message.approval;
                      if (approval === undefined) return;
                      void run(
                        {
                          _tag: "threadAction",
                          groupId: approval.groupId,
                          action: "answer_approval",
                          requestId: approval.requestId,
                          decision,
                        },
                        gt`Couldn't send your answer.`,
                      );
                    }}
                  />
                </SwipeToThreadRow>
              )}
            />
          )}
        </View>
        {failure === null ? null : (
          <Notice
            tone="danger"
            message={failure}
            onDismiss={() => setFailure(null)}
            dismissLabel={gt`Dismiss`}
          />
        )}
        {toast === null ? null : (
          <View pointerEvents="none" className="absolute inset-x-0 bottom-24 items-center px-5">
            <Toast message={toast} />
          </View>
        )}
        <View
          style={{ paddingBottom: insets.bottom, display: tab === "messages" ? "flex" : "none" }}
          className="border-t border-border-subtle"
        >
          {/* Pinned directly above the composer so it never floats mid-stream under the last message. */}
          <TypingStrip live={live.data} overview={overview} />
          {readOnly ? (
            <Text className="px-5 py-3 text-sm text-foreground-muted">
              {gt`This channel is archived. Its messages are kept, but no one can post.`}
            </Text>
          ) : mustJoin && groupId !== null ? (
            <View className="px-5 py-3">
              <Button
                label={gt`Join channel`}
                loading={busy}
                onPress={() => void run({ _tag: "join", groupId }, gt`Couldn't join the channel.`)}
              />
            </View>
          ) : repliesOnly && !rootId && !editing ? (
            <Text className="px-5 py-3 text-sm text-foreground-muted">{gt`Only channel admins can post here. You can reply in threads.`}</Text>
          ) : (
            <MessagingComposer
              context={{
                environmentId,
                overview,
                channel,
                place: scope + id,
                orgAdmin,
                trusphere: cards !== undefined,
                openView: setView,
                summarize: () => setSettingsOpen(true),
                search: (text) => {
                  setSearchText(text);
                  if (advanced) setView("search");
                  else setSettingsOpen(true);
                },
              }}
              groups={groups}
              onInputFocus={setTyping}
              repliesOnly={repliesOnly}
              key={editing?.id ?? "new"}
              overview={overview}
              activity={activity}
              draftKey={id}
              rootId={rootId}
              confidential={confidential}
              inThread={rootId !== null}
              directMessage={channel?.kind === "dm"}
              editing={editing}
              replyingTo={replyingTo}
              busy={busy}
              onTyping={onTyping}
              onCancelEdit={() => setEditing(null)}
              onCancelReply={() => setReplyingTo(null)}
              streamUpload={
                files && groupId
                  ? (asset) => {
                      setBusy(true);
                      return transfer.upload(groupId, asset).finally(() => setBusy(false));
                    }
                  : undefined
              }
              onUpload={async (file) =>
                groupId === null
                  ? null
                  : ((
                      await run({ _tag: "upload", groupId, ...file }, gt`Couldn't attach the file.`)
                    )?.attachment ?? null)
              }
              onSend={async ({
                bot,
                groups: mentionFields,
                content,
                attachments,
                mentions,
                alsoToChannel,
                clientOperationId,
              }) => {
                const payload =
                  replyingTo !== null && editing === null
                    ? formatQuoteReply(
                        displayName(replyingTo.author, overview.people),
                        replyingTo.content,
                        content,
                      )
                    : content;
                if (editing !== null && groupId !== null) {
                  const done = await run(
                    { _tag: "edit", groupId, eventId: editing.id, content, clientOperationId },
                    gt`Couldn't save the edit.`,
                  );
                  if (done !== null) setEditing(null);
                  return done !== null;
                }
                if (conversation._tag === "confidential") {
                  const sent =
                    (await run(
                      {
                        _tag: "sendConfidential",
                        peer: conversation.peer,
                        content: payload,
                        clientOperationId,
                      },
                      gt`Couldn't send the message.`,
                    )) !== null;
                  if (sent) {
                    activity.sent({ key: props.conversationKey });
                    setReplyingTo(null);
                  }
                  return sent;
                }
                const sent =
                  (await run(
                    bot
                      ? {
                          _tag: "botCommand",
                          bot,
                          groupId: conversation.groupId,
                          content,
                          mentions,
                          ...(rootId ? { rootId, alsoToChannel } : {}),
                        }
                      : {
                          _tag: "post",
                          ...mentionFields,
                          groupId: conversation.groupId,
                          content: payload,
                          clientOperationId,
                          ...(attachments.length > 0 ? { attachments } : {}),
                          ...(mentions.length > 0 ? { mentions } : {}),
                          ...(rootId === null
                            ? {}
                            : {
                                rootId,
                                alsoToChannel,
                                ...(replyingTo !== null && replyingTo.id !== rootId
                                  ? { replyTo: replyingTo.id }
                                  : {}),
                              }),
                        },
                    gt`Couldn't send the message.`,
                  )) !== null;
                if (sent) {
                  activity.sent({
                    key: props.conversationKey,
                    ...(rootId ? { rootId } : {}),
                    excerpt: content.slice(0, 120),
                  });
                  setReplyingTo(null);
                }
                return sent;
              }}
            />
          )}
        </View>

        <ConversationSettingsSheet
          key={searchText}
          initialQuery={searchText}
          find={advanced ? () => setView("search") : null}
          controls={
            <>
              {groupId && settingsOpen ? <PreviewSetting environmentId={environmentId} /> : null}
              {groupId && settingsOpen && on("summaries") ? (
                <PingSummaryPanel
                  environmentId={environmentId}
                  groupId={groupId}
                  overview={overview}
                  rootId={rootId}
                  cursor={openedAt}
                  messages={items.flatMap((i) => (i.kind === "message" ? [i.message] : []))}
                  open={(id) => {
                    setSettingsOpen(false);
                    void fileMessage(groupId, id);
                  }}
                />
              ) : null}
              <PingControls
                environmentId={environmentId}
                channel={channel}
                catalog={overview.emoji ?? []}
                orgAdmin={orgAdmin}
              />
            </>
          }
          open={settingsOpen}
          onClose={() => {
            setSettingsOpen(false);
            setSearchText("");
          }}
          title={title}
          conversationKey={props.conversationKey}
          kind={conversationKind}
          channel={channel}
          overview={overview}
          live={live.data}
          presenceNow={presenceNow}
          prefs={prefs}
          synced={!!synced}
          onToggleMute={() => mute({ key: props.conversationKey, kind: conversationKind })}
          onTogglePin={() => pin(props.conversationKey)}
          onChooseNotify={(level) =>
            mute({ key: props.conversationKey, kind: conversationKind }, level)
          }
          onSearch={searchConversation}
        />

        <MessageActionSheet
          environmentId={environmentId}
          customEmoji={on("emoji")}
          repliesOnly={repliesOnly && !rootId}
          message={menuMessage}
          onClose={() => setMenuMessage(null)}
          overview={overview}
          extraActions={
            <>
              {canPin && menuMessage && groupId ? (
                <Button
                  label={channel?.pins?.includes(menuMessage.id) ? gt`Unpin` : gt`Pin message`}
                  tone="text"
                  size="compact"
                  onPress={() => {
                    setMenuMessage(null);
                    void setPin(groupId, menuMessage.id, !channel?.pins?.includes(menuMessage.id));
                  }}
                />
              ) : null}
              {on("threads") && groupId && !rootId && menuMessage ? (
                <ThreadFollow
                  key={menuMessage.id}
                  environmentId={environmentId}
                  overview={overview}
                  groupId={groupId}
                  rootId={menuMessage.rootId ?? menuMessage.id}
                  messages={items.flatMap((i) => (i.kind === "message" ? [i.message] : []))}
                  close={() => setMenuMessage(null)}
                />
              ) : null}
            </>
          }
          canReact={groupId !== null}
          canThread={groupId !== null && rootId === null}
          canForward={groupId !== null}
          isSaved={menuMessage !== null && savedIds.has(menuMessage.id)}
          readOnly={readOnly}
          onReact={(emoji) => {
            if (groupId === null || menuMessage === null) return;
            void run(
              reactionToggleAction({
                groupId,
                message: menuMessage,
                emoji,
                clientOperationId: newClientOperationId(),
              }),
              gt`Couldn't react.`,
            );
          }}
          onQuoteReply={() => {
            if (menuMessage === null) return;
            setEditing(null);
            setReplyingTo(menuMessage);
          }}
          onReplyInThread={() => {
            if (menuMessage === null) return;
            openThread(menuMessage.id);
          }}
          onForward={() => {
            if (menuMessage === null) return;
            setForwardingMessage(menuMessage);
          }}
          onCopyText={() => {
            if (menuMessage !== null) void copyMessageText(menuMessage);
          }}
          onCopyLink={() => {
            if (menuMessage !== null) void copyMessageLink(menuMessage);
          }}
          onToggleSave={() => {
            if (menuMessage !== null) toggleSave(menuMessage);
          }}
          onRemind={(preset) => {
            if (menuMessage !== null) void setReminder(menuMessage, preset);
          }}
          onMarkUnread={() => {
            if (menuMessage === null) return;
            void run(
              markUnreadAction({ conversation, items, messageId: menuMessage.id }),
              gt`Couldn't mark it unread.`,
            );
          }}
          onEdit={() => {
            if (menuMessage === null) return;
            setReplyingTo(null);
            setEditing(menuMessage);
          }}
          onDelete={() => {
            if (menuMessage !== null) confirmDelete(menuMessage);
          }}
        />

        <ForwardPickerSheet
          message={forwardingMessage}
          overview={overview}
          busy={busy}
          onClose={() => setForwardingMessage(null)}
          onSelect={(destination) => {
            if (forwarding.current) return;
            forwarding.current = true;
            void forwardTo(destination).finally(() => {
              forwarding.current = false;
            });
          }}
        />
      </View>
    </KeyboardAvoidingView>
  );
}
