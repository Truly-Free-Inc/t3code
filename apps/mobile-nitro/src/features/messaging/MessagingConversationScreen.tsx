import { useAtomValue } from "@effect/atom-react";
import { pingRepliesOnly } from "@t3tools/client-runtime/state/ping-emoji";
import {
  draftId,
  moveConversation,
  pingActivity,
  pingScope,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  channelTimeline,
  displayName,
  markUnreadAction,
  mergeConversation,
  messageAvatars,
  newClientOperationId,
  parseConversationKey,
  reactionToggleAction,
  readCursorAction,
  startsMessageRun,
  threadReplyCount,
  threadTimeline,
  type MessagingTimelineItem,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import {
  messageReference,
  messagingMessageLink,
  type ForwardDestination,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type {
  TeamRelayAttachment,
  TeamRelayChatAction,
  TeamRelayChatHistory,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import { SharedThreadScreen } from "../sharedThread/SharedThreadScreen.tsx";
import { ConversationSettingsPanel, ForwardPickerPanel } from "./MessagingConversationPanels.tsx";
import {
  flipPinnedConversation,
  flipSavedMessage,
  useMessagingPrefs,
} from "./messagingPrefsStore.ts";
import { teamRelayEnvironment, useTruSphereCards } from "./messagingState.ts";
import { PingBookmarksStrip } from "./PingBookmarksStrip.tsx";
import { PingConversationComposer } from "./PingConversationComposer.tsx";
import {
  PingConversationTabBar,
  PingConversationTabPanel,
  usePingConversationLiveRefresh,
  type PingConversationTab,
} from "./PingConversationTabsView.tsx";
import { downloadAndSharePingAttachment, previewPingAttachment } from "./pingFilesTransfer.ts";
import {
  buildConversationNavMenu,
  buildThreadFollowIndex,
  confirmDeletePingMessage,
  findOrLoadConversationMessage,
  forwardPingMessage,
  loadOlderPingHistoryPage,
  searchLegacyPingConversation,
  sharePingFileToDestination,
  togglePingMessagePin,
  useNitroConversationMute,
  usePingConversationShortcuts,
  usePingInboxUpdate,
  usePingThreadFollow,
} from "./pingInboxUpdate.ts";
import { PingHuddleHeaderBanner } from "./PingHuddleBanner.tsx";
import { useNitroLaterMessages } from "./pingLaterSync.ts";
import { useNitroPingLinkPreviews } from "./PingLinkPreviewsView.tsx";
import { PingMessageBlock } from "./PingMessageBlock.tsx";
import { useNitroPingKeywords } from "./PingNotifySettingsView.tsx";
import { shouldUseServerPingSearch } from "./pingRound3.logic.ts";
import { initialPingSearchQuery, PingSearchView } from "./PingSearchView.tsx";
import { PingSwitcherView, useRememberRecentPing } from "./PingSwitcherView.tsx";
import {
  showBriefToast,
  useIsPingOrgAdmin,
  useNitroPingSidebar,
  usePingFeature,
} from "./pingSidebarStorage.ts";
import { PingEphemeralReplies, useNitroPingSlashCommands } from "./pingSlashCommands.tsx";
import { PingSummaryPanel, useNitroPingSummaries } from "./PingSummaryPanel.tsx";

const NO_THREADS_DOC = Atom.make((): PingStateEntries<"threads"> | null => null);

/** apps/mobile's MessagingConversation: a channel, DM or confidential DM, or one thread in it. */
export function MessagingConversationScreen() {
  const m = useMessages();
  const params = useRoute().params as DetailRoutes["MessagingConversation"];
  const conversation = parseConversationKey(params.conversationKey);
  const overviewResult = useAtomValue(
    teamRelayEnvironment.chatOverview({ environmentId: params.environmentId, input: {} }),
  );
  const overview = AsyncResult.getOrElse(overviewResult, () => null);
  if (conversation === null || overview === null) {
    return (
      <View layout={{ flex: 1 }}>
        <NavigationBar title={{ text: m(msg("Conversation")) }} />
      </View>
    );
  }
  const sharedThread =
    conversation._tag === "group"
      ? overview.channels.find(
          (channel) => channel.groupId === conversation.groupId && channel.kind === "t3_thread",
        )
      : undefined;
  // Links, notifications and Ping's cards name a shared thread by its conversation too.
  if (sharedThread !== undefined) {
    return (
      <SharedThreadScreen
        key={sharedThread.groupId}
        environmentId={params.environmentId}
        overview={overview}
        channel={sharedThread}
      />
    );
  }
  return (
    <Conversation
      key={`${pingScope(params.environmentId, overview.me)}:${params.conversationKey}:${params.thread ?? ""}`}
      environmentId={params.environmentId}
      conversationKey={params.conversationKey}
      conversation={conversation}
      overview={overview}
      rootId={params.thread ?? null}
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
  const { focusComposer, messageId: initialMessageId } = useRoute()
    .params as DetailRoutes["MessagingConversation"];
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const prefs = useMessagingPrefs();
  const scope = pingScope(environmentId, overview.me);
  const activity = useAtomValue(pingActivity(scope));
  const id = draftId(props.conversationKey, rootId);
  const place = `${scope}:${id}`;
  const cards = useTruSphereCards(environmentId, overview.people);
  const avatarOf = messageAvatars(overview.people, cards);

  const sidebarOn = usePingFeature(environmentId, "sidebar");
  const activityOn = usePingFeature(environmentId, "activity");
  const threadsOn = usePingFeature(environmentId, "threads");
  const filesOn = usePingFeature(environmentId, "files");
  const slashCommandsOn = usePingFeature(environmentId, "slashCommands");
  const mentionsOn = usePingFeature(environmentId, "mentions");
  const shortcutsOn = usePingFeature(environmentId, "shortcuts");
  const emojiOn = usePingFeature(environmentId, "emoji");
  const channelAdminOn = usePingFeature(environmentId, "channelAdmin");
  const messageActionsOn = usePingFeature(environmentId, "messageActions");
  const huddlesOn = usePingFeature(environmentId, "huddles");
  const searchOn = usePingFeature(environmentId, "search");
  const notificationsOn = usePingFeature(environmentId, "notifications");
  const isOrgAdmin = useIsPingOrgAdmin(environmentId);
  const laterMessages = useNitroLaterMessages(environmentId);
  const linkPreviews = useNitroPingLinkPreviews(environmentId, conversation);
  const canSummarize = useNitroPingSummaries(environmentId, conversation);

  const {
    layout: sidebarLayout,
    change: changeSidebarLayout,
    muteSyncOn,
    muteSynced,
    syncMute,
    effectiveNotifyOverrides,
  } = useNitroPingSidebar(environmentId, scope, prefs);

  useRememberRecentPing(scope, props.conversationKey, searchOn);

  const historyInput = {
    conversation,
    ...(rootId !== null ? { threadRootId: rootId } : {}),
  };
  const newest = AsyncResult.getOrElse(
    useAtomValue(
      teamRelayEnvironment.chatHistory({
        environmentId,
        input: historyInput,
      }),
    ),
    () => null,
  );
  const live = AsyncResult.getOrElse(
    useAtomValue(teamRelayEnvironment.chatLive({ environmentId, input: { conversation } })),
    () => null,
  );

  const [failure, setFailure] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [composerKey, setComposerKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [searchOverlay, setSearchOverlay] = useState<{ readonly initialQuery?: string } | null>(
    null,
  );
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [initialSearchQuery, setInitialSearchQuery] = useState<string | undefined>(undefined);
  const [forwardingMessage, setForwardingMessage] = useState<TeamRelayChatMessage | null>(null);
  const [sharingAttachment, setSharingAttachment] = useState<TeamRelayAttachment | null>(null);
  const [replyingTo, setReplyingTo] = useState<TeamRelayChatMessage | null>(null);
  const [editing, setEditing] = useState<TeamRelayChatMessage | null>(null);
  const [activeTab, setActiveTab] = useState<PingConversationTab>("messages");
  const [scrollTo, setScrollTo] = useState<{ readonly key: string } | null>(null);
  const [showAttachmentPreviews, setShowAttachmentPreviews] = useState(true);

  const lastReadSent = useRef<string | null>(null);
  const forwarding = useRef(false);
  const forwardOperations = useRef(new Map<string, string>());
  const [older, setOlder] = useState<ReadonlyArray<TeamRelayChatHistory>>([]);
  const [presenceNow, setPresenceNow] = useState(() => Date.now());

  // Presence statuses lapse on this device's clock.
  useEffect(() => {
    const timer = setInterval(() => setPresenceNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const channel =
    conversation._tag === "group"
      ? overview.channels.find((candidate) => candidate.groupId === conversation.groupId)
      : undefined;
  const [openedReadCursor] = useState(() => channel?.readCursor);
  const groupId = conversation._tag === "group" ? conversation.groupId : null;
  const confidential = conversation._tag === "confidential";
  const canServerSearch = shouldUseServerPingSearch(searchOn, groupId);
  const keywordMatcher = useNitroPingKeywords(environmentId, notificationsOn && !confidential);
  if (!canServerSearch && searchOverlay !== null) setSearchOverlay(null);
  if (!searchOn && switcherOpen) setSwitcherOpen(false);
  const conversationKind = confidential ? ("confidential" as const) : (channel?.kind ?? "public");
  const items = mergeConversation(newest === null ? older : [newest, ...older], live);
  const lastPage = older.at(-1) ?? newest;
  const shown: ReadonlyArray<MessagingTimelineItem> =
    rootId === null
      ? channelTimeline(items)
      : threadTimeline(items, rootId).map((message) => ({
          kind: "message" as const,
          id: message.id,
          message,
        }));
  const title = confidential
    ? displayName(conversation.peer, overview.people)
    : channel?.kind === "dm"
      ? channel.members
          .filter((member) => member !== overview.me)
          .map((member) => displayName(member, overview.people))
          .join(", ")
      : (channel?.name ?? "");

  const showConversationTabs = filesOn && rootId === null && groupId !== null && !confidential;
  const effectiveTab: PingConversationTab = showConversationTabs ? activeTab : "messages";
  usePingConversationLiveRefresh({
    environmentId,
    groupId,
    enabled: showConversationTabs,
    live,
  });

  const threadsDoc = useAtomValue(
    threadsOn && groupId !== null && !confidential
      ? teamRelayEnvironment.pingDocument(environmentId, "threads")
      : NO_THREADS_DOC,
  );
  const updateInbox = usePingInboxUpdate(environmentId);
  const openThreadFollow = usePingThreadFollow({
    environmentId,
    groupId,
    rootId,
    items,
    overview,
    openInThread: rootId !== null,
  });
  const threadFollowIndex = useMemo(
    () =>
      threadsOn && rootId === null && groupId !== null && !confidential && threadsDoc
        ? buildThreadFollowIndex({ entries: threadsDoc, groupId, items, overview })
        : null,
    [confidential, groupId, items, overview, rootId, threadsDoc, threadsOn],
  );
  const pinnedIds = useMemo(
    () => (filesOn && channel !== undefined ? new Set(channel.pins ?? []) : null),
    [channel, filesOn],
  );

  const savedIds = new Set(
    (laterMessages.later ? laterMessages.syncedSaved : prefs.savedMessages).map(
      (entry) => entry.messageId,
    ),
  );
  const { isMuted, toggleMute, onChooseNotify } = useNitroConversationMute({
    conversationKey: props.conversationKey,
    conversationKind,
    prefs,
    effectiveNotifyOverrides,
    muteSyncOn,
    muteSynced,
    syncMute,
  });
  const isPinned = sidebarOn
    ? sidebarLayout.pinnedConversations.includes(props.conversationKey)
    : prefs.pinnedConversations.includes(props.conversationKey);

  const togglePin = () => {
    if (sidebarOn) {
      changeSidebarLayout(
        moveConversation(sidebarLayout, props.conversationKey, isPinned ? null : "pinned"),
      );
      return;
    }
    flipPinnedConversation(props.conversationKey);
  };

  const run = async (input: TeamRelayChatAction, fallback: string) => {
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      setFailure(teamRelayFailure(Cause.squash(result.cause)) ?? fallback);
      return null;
    }
    return result.value;
  };

  const read = readCursorAction({ conversation, items, me: overview.me, channel });
  const readKey = read?._tag === "setReadCursor" ? (read.cursor?.eventId ?? null) : null;
  // Hold reading cursor while the user is browsing Files, Pins or Links tabs.
  useEffect(() => {
    if (effectiveTab !== "messages") return;
    if (read === null || readKey === null || lastReadSent.current === readKey) return;
    lastReadSent.current = readKey;
    void runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: read },
      { reportFailure: false },
    );
  }, [effectiveTab, environmentId, lastReadSent, read, readKey]);

  const slashCommands = useNitroPingSlashCommands({
    environmentId,
    place,
    overview,
    channel,
    isOrgAdmin,
    hasTruSphere: cards !== undefined,
    onOpenConversation: (conversationKey) =>
      navigation.replace("MessagingConversation", { environmentId, conversationKey }),
    onOpenNewMessage: () => navigation.navigate("NewMessage", { environmentId }),
    onOpenSearch: (searchQuery) => {
      if (canServerSearch) {
        setSearchOverlay({
          initialQuery: initialPingSearchQuery({
            overview,
            currentGroupId: groupId,
            initialQuery: searchQuery,
          }),
        });
        return;
      }
      setInitialSearchQuery(searchQuery);
      setSettingsOpen(true);
    },
    onLeft: () => {
      if (navigation.canGoBack()) navigation.goBack();
    },
    onShowPreviews: setShowAttachmentPreviews,
    ...(canSummarize ? { onSummarize: () => setSummaryOpen(true) } : {}),
  });

  usePingConversationShortcuts({
    environmentId,
    scope,
    conversationKey: props.conversationKey,
    active:
      !settingsOpen &&
      !summaryOpen &&
      !searchOverlay &&
      !switcherOpen &&
      !forwardingMessage &&
      !sharingAttachment &&
      rootId === null,
    sidebarOn,
    shortcutsOn,
    activityOn,
    threadsOn,
    filesOn,
    searchOn,
    onOpenSwitcher: () => setSwitcherOpen(true),
    navigation,
  });

  const loadOlder = async () => {
    const page = await loadOlderPingHistoryPage({
      environmentId,
      conversation,
      rootId,
      items,
      lastPage,
    });
    if (page !== null) setOlder((pages) => [...pages, page]);
    else setFailure(m(msg("Couldn't load earlier messages.")));
  };

  const openThread = (threadRootId: string, targetMessageId?: string) => {
    if (!threadsOn) {
      const item = items.find((entry) => entry.id === threadRootId);
      activity.visitThread(
        props.conversationKey,
        threadRootId,
        item?.kind === "message" ? item.message.content : "",
      );
    }
    navigation.push("MessagingConversation", {
      environmentId,
      conversationKey: props.conversationKey,
      thread: threadRootId,
      ...(targetMessageId ? { messageId: targetMessageId } : {}),
    });
  };

  const jumpToMessage = async (messageId: string) => {
    const { pages, target } = await findOrLoadConversationMessage({
      environmentId,
      conversation,
      rootId,
      messageId,
      newest,
      older,
      live,
    });
    if (pages.length > older.length) setOlder(pages);
    setActiveTab("messages");
    if (target?._tag === "channel") {
      setScrollTo({ key: messageId });
      return;
    }
    if (target?._tag === "thread") {
      openThread(target.rootId, messageId);
      return;
    }
    showBriefToast(m(msg("Could not find that message in this conversation.")));
  };

  const jumpedInitialMessage = useRef<string | null>(null);
  const runInitialJump = useEffectEvent((targetId: string) => void jumpToMessage(targetId));
  useEffect(() => {
    if (!initialMessageId || newest === null || jumpedInitialMessage.current === initialMessageId) {
      return;
    }
    jumpedInitialMessage.current = initialMessageId;
    runInitialJump(initialMessageId);
  }, [initialMessageId, newest]);

  const searchConversation = (query: string) =>
    searchLegacyPingConversation({
      groupId,
      conversationKey: props.conversationKey,
      items,
      query,
      run,
      m,
    });

  const forwardTo = async (destination: ForwardDestination) => {
    if (forwardingMessage === null || groupId === null) return;
    const ok = await forwardPingMessage({
      sourceGroupId: groupId,
      message: forwardingMessage,
      destination,
      operations: forwardOperations.current,
      run,
      m,
    });
    if (ok) setForwardingMessage(null);
  };

  const shareFileTo = async (destination: ForwardDestination) => {
    if (sharingAttachment === null || groupId === null) return;
    const error = await sharePingFileToDestination({
      environmentId,
      sourceGroupId: groupId,
      destination,
      attachment: sharingAttachment,
      run,
      m,
    });
    if (error === null) setSharingAttachment(null);
    else setFailure(error);
  };

  const confirmDelete = async (message: TeamRelayChatMessage) => {
    if (groupId === null || !(await confirmDeletePingMessage(m))) return;
    await run(
      { _tag: "delete", groupId, eventId: message.id, clientOperationId: newClientOperationId() },
      m(msg("Couldn't delete the message.")),
    );
  };

  const readOnly = channel?.archived === true;
  const mustJoin = channel !== undefined && !channel.member;
  const repliesOnly = pingRepliesOnly(channel);
  const canPostHere = !readOnly && !mustJoin && (rootId !== null || !repliesOnly);
  const canPinHere = !readOnly && !mustJoin && groupId !== null && !confidential && !repliesOnly;
  const emojiCatalog = new Map((overview.emoji ?? []).map((item) => [item.name, item]));

  if (settingsOpen) {
    return (
      <ConversationSettingsPanel
        environmentId={environmentId}
        title={title}
        conversationKey={props.conversationKey}
        kind={conversationKind}
        channel={channel}
        overview={overview}
        live={live}
        presenceNow={presenceNow}
        prefs={muteSynced ? { ...prefs, notifyOverrides: effectiveNotifyOverrides } : prefs}
        isMutedOverride={isMuted}
        isPinnedOverride={isPinned}
        syncedMuteOnly={muteSyncOn}
        initialSearchQuery={initialSearchQuery}
        onClose={() => {
          setSettingsOpen(false);
          setInitialSearchQuery(undefined);
        }}
        onToggleMute={toggleMute}
        onTogglePin={togglePin}
        onChooseNotify={onChooseNotify}
        onSearch={searchConversation}
      />
    );
  }

  if (summaryOpen && canSummarize) {
    return (
      <PingSummaryPanel
        environmentId={environmentId}
        overview={overview}
        conversation={conversation}
        threadRootId={rootId}
        title={title}
        items={items}
        openedAt={openedReadCursor}
        onOpenMessage={(eventId) => {
          setSummaryOpen(false);
          void jumpToMessage(eventId);
        }}
        onClose={() => setSummaryOpen(false)}
      />
    );
  }

  if (forwardingMessage !== null || sharingAttachment !== null) {
    return (
      <ForwardPickerPanel
        overview={overview}
        onClose={() => {
          setForwardingMessage(null);
          setSharingAttachment(null);
        }}
        onSelect={(destination) => {
          if (forwarding.current) return;
          forwarding.current = true;
          const work =
            forwardingMessage !== null ? forwardTo(destination) : shareFileTo(destination);
          void work.finally(() => {
            forwarding.current = false;
          });
        }}
      />
    );
  }

  if (searchOverlay !== null && canServerSearch) {
    return (
      <PingSearchView
        environmentId={environmentId}
        overview={overview}
        live={live}
        filesOn={filesOn}
        currentGroupId={groupId}
        initialQuery={searchOverlay.initialQuery}
        onOpenMessage={(targetKey, messageId, thread) => {
          setSearchOverlay(null);
          if (targetKey === props.conversationKey && !thread && messageId) {
            void jumpToMessage(messageId);
            return;
          }
          navigation.navigate("MessagingConversation", {
            environmentId,
            conversationKey: targetKey,
            ...(thread ? { thread } : {}),
            ...(messageId ? { messageId } : {}),
          });
        }}
        onClose={() => setSearchOverlay(null)}
      />
    );
  }

  if (switcherOpen && searchOn) {
    return (
      <PingSwitcherView
        environmentId={environmentId}
        scope={scope}
        overview={overview}
        onOpenConversation={(targetKey) => {
          setSwitcherOpen(false);
          if (targetKey !== props.conversationKey) {
            navigation.replace("MessagingConversation", {
              environmentId,
              conversationKey: targetKey,
            });
          }
        }}
        onSearchMessages={(initialQuery) => {
          setSwitcherOpen(false);
          setSearchOverlay({ initialQuery });
        }}
        onClose={() => setSwitcherOpen(false)}
      />
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: rootId === null ? title : m(msg({ context: "screen title" })`Thread`) }}
        menu={buildConversationNavMenu({
          rootId,
          isMuted,
          isPinned,
          canSummarize,
          searchOn: canServerSearch,
          threadFollowAvailable: openThreadFollow.available,
          threadFollowing: openThreadFollow.following,
          onOpenSettings: () => setSettingsOpen(true),
          onOpenSearch: () =>
            setSearchOverlay({
              initialQuery: initialPingSearchQuery({ overview, currentGroupId: groupId }),
            }),
          onToggleMute: toggleMute,
          onTogglePin: togglePin,
          onOpenSummary: () => setSummaryOpen(true),
          onToggleThreadFollow: openThreadFollow.toggle,
          m,
        })}
      />

      {huddlesOn && rootId === null && channel !== undefined && !confidential ? (
        <PingHuddleHeaderBanner
          environmentId={environmentId}
          groupId={channel.groupId}
          people={overview.people}
        />
      ) : null}

      {showConversationTabs ? (
        <>
          <PingConversationTabBar
            active={effectiveTab}
            onChange={setActiveTab}
            pinCount={channel?.pins?.length ?? 0}
          />
          <PingBookmarksStrip
            environmentId={environmentId}
            groupId={groupId}
            canEdit={canPostHere}
          />
        </>
      ) : null}

      {effectiveTab !== "messages" && groupId !== null ? (
        <PingConversationTabPanel
          activeTab={effectiveTab}
          environmentId={environmentId}
          groupId={groupId}
          overview={overview}
          cards={cards}
          canPin={canPinHere}
          onPreview={(attachment) =>
            void previewPingAttachment(navigation, environmentId, attachment, m)
          }
          onDownload={(attachment) =>
            void downloadAndSharePingAttachment(environmentId, attachment, m)
          }
          onShare={(attachment) => setSharingAttachment(attachment)}
          onJump={(messageId) => void jumpToMessage(messageId)}
          onPinsChanged={() =>
            appAtomRegistry.refresh(teamRelayEnvironment.chatOverview({ environmentId, input: {} }))
          }
        />
      ) : (
        <ScrollPage
          gap={4}
          paddingTop={8}
          paddingBottom={16}
          paddingHorizontal={16}
          scrollTo={scrollTo}
          footer={
            <PingConversationComposer
              environmentId={environmentId}
              conversationKey={props.conversationKey}
              conversation={conversation}
              channel={channel}
              overview={overview}
              live={live}
              presenceNow={presenceNow}
              rootId={rootId}
              draftId={id}
              activity={activity}
              focusComposer={focusComposer}
              failure={failure}
              setFailure={setFailure}
              editing={editing}
              setEditing={setEditing}
              editDraft={editDraft}
              setEditDraft={setEditDraft}
              composerKey={composerKey}
              bumpComposerKey={() => setComposerKey((key) => key + 1)}
              replyingTo={replyingTo}
              setReplyingTo={setReplyingTo}
              isOrgAdmin={isOrgAdmin}
              filesOn={filesOn}
              mentionsOn={mentionsOn}
              emojiOn={emojiOn}
              emojiCatalog={emojiCatalog}
              channelAdminOn={channelAdminOn}
              slashCommandsOn={slashCommandsOn}
              slashCommands={slashCommands}
              runAction={run}
            />
          }
        >
          {lastPage?.hasMore === true ? (
            <Button
              key="older"
              compact
              label={m(msg("Load earlier"))}
              onPress={() => void loadOlder()}
            />
          ) : null}
          {confidential ? (
            <Text key="e2ee" fontSize={13} color={theme.muted} numberOfLines={0}>
              {m(msg("End-to-end encrypted. Only you and this person can read it."))}
            </Text>
          ) : null}
          {shown.flatMap((item, index) => {
            if (item.kind === "activity") return [];
            const threadRootId = item.message.rootId ?? item.message.id;
            const followState = threadFollowIndex?.get(threadRootId) ?? null;
            const isMessagePinned =
              pinnedIds !== null ? pinnedIds.has(item.message.id) : item.message.pinned === true;
            return [
              <PingMessageBlock
                key={item.id}
                environmentId={environmentId}
                message={item.message}
                overview={overview}
                avatar={avatarOf(item.message.author)}
                startsRun={startsMessageRun(
                  previousMessage(shown[index - 1]),
                  item.message,
                  overview.people,
                )}
                replies={
                  rootId === null && groupId !== null ? threadReplyCount(items, item.message) : 0
                }
                saved={savedIds.has(item.message.id)}
                pinned={isMessagePinned}
                canReact={!readOnly && groupId !== null}
                canThread={!readOnly && groupId !== null && rootId === null}
                canForward={groupId !== null}
                readOnly={readOnly}
                mentionsEnabled={mentionsOn}
                emojiEnabled={emojiOn}
                emojiCatalog={emojiCatalog}
                filesEnabled={filesOn}
                canPin={canPinHere}
                showAttachmentPreviews={showAttachmentPreviews}
                linkPreviews={linkPreviews}
                canHideLinkPreviews={!readOnly && !mustJoin && item.message.author === overview.me}
                confidential={confidential}
                keywordMatcher={keywordMatcher}
                onRemind={
                  laterMessages.remind && !confidential
                    ? () =>
                        laterMessages.remind?.({
                          ...messageReference({
                            message: item.message,
                            conversationKey: props.conversationKey,
                            overview,
                          }),
                          savedAt: Date.now(),
                        })
                    : undefined
                }
                threadFollow={
                  followState
                    ? {
                        following: followState.following,
                        onToggle: () => {
                          void updateInbox({
                            doc: "threads",
                            changes: [
                              {
                                id: followState.id,
                                value: {
                                  follow: !followState.following,
                                  readAt: Math.max(followState.readAt, followState.lastAt),
                                },
                              },
                            ],
                          });
                        },
                      }
                    : undefined
                }
                buttonsEnabled={messageActionsOn && groupId !== null && !confidential}
                onPickButton={
                  groupId !== null
                    ? (buttonId) => {
                        void run(
                          {
                            _tag: "botAction",
                            groupId,
                            eventId: item.message.id,
                            button: buttonId,
                          },
                          m(msg("Couldn't send your choice.")),
                        );
                      }
                    : undefined
                }
                onTogglePin={
                  groupId !== null
                    ? (pinned) =>
                        void togglePingMessagePin({
                          environmentId,
                          groupId,
                          eventId: item.message.id,
                          pinned,
                          m,
                        })
                    : undefined
                }
                onOpenAttachment={(attachment) =>
                  void previewPingAttachment(navigation, environmentId, attachment, m)
                }
                onOpenThread={() => openThread(threadRootId)}
                onQuoteReply={() => {
                  setEditing(null);
                  setReplyingTo(item.message);
                }}
                onForward={() => setForwardingMessage(item.message)}
                onCopyText={() => {
                  copyText(item.message.content);
                  showBriefToast(m(msg("Copied")));
                }}
                onCopyLink={() => {
                  copyText(
                    messagingMessageLink({
                      environmentId,
                      conversationKey: props.conversationKey,
                      messageId: item.message.id,
                      rootId,
                    }),
                  );
                  showBriefToast(m(msg("Link copied")));
                }}
                onReact={(emoji) => {
                  if (groupId === null) return;
                  void run(
                    reactionToggleAction({
                      groupId,
                      message: item.message,
                      emoji,
                      clientOperationId: newClientOperationId(),
                    }),
                    m(msg("Couldn't react.")),
                  );
                }}
                onToggleSave={() => {
                  const ref = {
                    ...messageReference({
                      message: item.message,
                      conversationKey: props.conversationKey,
                      overview,
                    }),
                    savedAt: Date.now(),
                  };
                  if (laterMessages.later) {
                    laterMessages.toggleSaved(ref);
                    return;
                  }
                  const saved = flipSavedMessage(ref);
                  showBriefToast(saved ? m(msg("Saved")) : m(msg("Removed from saved")));
                }}
                onEdit={() => {
                  setReplyingTo(null);
                  setEditing(item.message);
                  setEditDraft(item.message.content);
                  setComposerKey((key) => key + 1);
                }}
                onDelete={() => void confirmDelete(item.message)}
                onMarkUnread={() => {
                  void run(
                    markUnreadAction({ conversation, items, messageId: item.message.id }),
                    m(msg("Couldn't mark it unread.")),
                  );
                }}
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
                    m(msg("Couldn't send your answer.")),
                  );
                }}
              />,
            ];
          })}
          {slashCommandsOn ? <PingEphemeralReplies key="ephemeral" place={place} /> : null}
        </ScrollPage>
      )}
    </View>
  );
}

function previousMessage(item: MessagingTimelineItem | undefined) {
  return item?.kind === "message" ? item.message : undefined;
}
