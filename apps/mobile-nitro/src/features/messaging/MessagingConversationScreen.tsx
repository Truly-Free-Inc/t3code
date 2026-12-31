import { useAtomValue } from "@effect/atom-react";
import { pingRepliesOnly } from "@t3tools/client-runtime/state/ping-emoji";
import {
  draftId,
  moveConversation,
  nextPingRow,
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
  messagingConversationLevel,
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
  TeamRelayChatSearchHit,
  TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, copyText } from "../../ui/uikit.ts";
import {
  useHardwareKeyboardCommand,
  type HardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";
import { SharedThreadScreen } from "../sharedThread/SharedThreadScreen.tsx";
import { ConversationSettingsPanel, ForwardPickerPanel } from "./MessagingConversationPanels.tsx";
import {
  flipConversationMute,
  flipPinnedConversation,
  flipSavedMessage,
  updateConversationNotifyLevel,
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
  buildThreadFollowIndex,
  findOrLoadConversationMessage,
  usePingInboxUpdate,
  usePingThreadFollow,
} from "./pingInboxUpdate.ts";
import { PingMessageBlock } from "./PingMessageBlock.tsx";
import {
  getDrawnPingSections,
  markAllPingRead,
  requestPingView,
  showBriefToast,
  useIsPingOrgAdmin,
  useNitroPingSidebar,
  usePingFeature,
} from "./pingSidebarStorage.ts";
import { applyNitroMuteChoice, applyNitroNotifyChoice } from "./pingSidebarStorage.logic.ts";
import { PingEphemeralReplies, useNitroPingSlashCommands } from "./pingSlashCommands.tsx";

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
  const { focusComposer } = useRoute().params as DetailRoutes["MessagingConversation"];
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
  const isOrgAdmin = useIsPingOrgAdmin(environmentId);

  const {
    layout: sidebarLayout,
    change: changeSidebarLayout,
    synced,
    syncMute,
    effectiveNotifyOverrides,
  } = useNitroPingSidebar(environmentId, scope, prefs);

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
  const [draft, changeDraft] = useState(() => activity.drafts.get(id)?.text ?? "");
  const [composerKey, setComposerKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [initialSearchQuery, setInitialSearchQuery] = useState<string | undefined>(undefined);
  const [forwardingMessage, setForwardingMessage] = useState<TeamRelayChatMessage | null>(null);
  const [sharingAttachment, setSharingAttachment] = useState<TeamRelayAttachment | null>(null);
  const [replyingTo, setReplyingTo] = useState<TeamRelayChatMessage | null>(null);
  const [editing, setEditing] = useState<TeamRelayChatMessage | null>(null);
  const [stagedAttachments, setStagedAttachments] = useState<ReadonlyArray<TeamRelayAttachment>>(
    [],
  );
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
  const groupId = conversation._tag === "group" ? conversation.groupId : null;
  const confidential = conversation._tag === "confidential";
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

  const savedIds = new Set(prefs.savedMessages.map((entry) => entry.messageId));
  const isMuted =
    messagingConversationLevel({
      key: props.conversationKey,
      kind: conversationKind,
      global: "dms-and-mentions",
      overrides: synced ? effectiveNotifyOverrides : prefs.notifyOverrides,
    }) === "nothing";
  const isPinned = sidebarOn
    ? sidebarLayout.pinnedConversations.includes(props.conversationKey)
    : prefs.pinnedConversations.includes(props.conversationKey);

  const toggleMute = () => {
    applyNitroMuteChoice({
      sidebarOn,
      synced: synced !== null,
      key: props.conversationKey,
      nextMuted: !isMuted,
      syncMute,
      flipLocal: () =>
        flipConversationMute({
          key: props.conversationKey,
          kind: conversationKind,
          global: "dms-and-mentions",
        }),
      onLoading: () =>
        showBriefToast(m(msg("Ping is still loading your sidebar. Try again in a moment."))),
    });
  };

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
      setInitialSearchQuery(searchQuery);
      setSettingsOpen(true);
    },
    onLeft: () => {
      if (navigation.canGoBack()) navigation.goBack();
    },
    onShowPreviews: setShowAttachmentPreviews,
  });

  const enabledShortcuts: HardwareKeyboardCommand[] = [];
  if (!settingsOpen && !forwardingMessage && !sharingAttachment && rootId === null) {
    if (sidebarOn || shortcutsOn) enabledShortcuts.push("pingPrevious", "pingNext");
    if (shortcutsOn) {
      enabledShortcuts.push("pingPreviousUnread", "pingNextUnread", "pingMarkAllRead");
    }
    if (activityOn || threadsOn || filesOn) enabledShortcuts.push("pingViewAll");
    if (activityOn) enabledShortcuts.push("pingViewActivity");
    if (threadsOn) enabledShortcuts.push("pingViewThreads");
    if (filesOn) enabledShortcuts.push("pingViewFiles");
  }

  useHardwareKeyboardCommand(enabledShortcuts, (command) => {
    if (command === "pingViewAll") {
      requestPingView("all");
      if (navigation.canGoBack()) navigation.goBack();
      return true;
    }
    if (command === "pingViewActivity") {
      requestPingView("activity");
      if (navigation.canGoBack()) navigation.goBack();
      return true;
    }
    if (command === "pingViewThreads") {
      requestPingView("threads");
      if (navigation.canGoBack()) navigation.goBack();
      return true;
    }
    if (command === "pingViewFiles") {
      requestPingView("files");
      if (navigation.canGoBack()) navigation.goBack();
      return true;
    }
    if (command === "pingMarkAllRead") {
      void markAllPingRead(environmentId, m(msg("Couldn't mark everything read")));
      return true;
    }
    const sections = getDrawnPingSections(scope);
    if (!sections) return false;
    const step = command === "pingPrevious" || command === "pingPreviousUnread" ? -1 : 1;
    const unreadOnly = command === "pingPreviousUnread" || command === "pingNextUnread";
    const target = nextPingRow(sections, props.conversationKey, step, unreadOnly);
    if (target) {
      navigation.replace("MessagingConversation", {
        environmentId,
        conversationKey: target.key,
      });
    }
    return true;
  });

  const loadOlder = async () => {
    const oldest = items.find((item) => item.kind === "message" && item.message.id !== rootId);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatHistoryPage,
      {
        environmentId,
        input: {
          ...historyInput,
          ...(oldest?.kind === "message" ? { before: oldest.message.createdAt } : {}),
          ...(lastPage?.nextCursor ? { cursor: lastPage.nextCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") setOlder((pages) => [...pages, result.value]);
    else setFailure(m(msg("Couldn't load earlier messages.")));
  };

  const openThread = (messageId: string) => {
    if (!threadsOn) {
      const item = items.find((entry) => entry.id === messageId);
      activity.visitThread(
        props.conversationKey,
        messageId,
        item?.kind === "message" ? item.message.content : "",
      );
    }
    navigation.push("MessagingConversation", {
      environmentId,
      conversationKey: props.conversationKey,
      thread: messageId,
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
      openThread(target.rootId);
      return;
    }
    showBriefToast(m(msg("Could not find that message in this conversation.")));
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
    const result = await run(
      { _tag: "search", search: { query, groupIds: [groupId], limit: 50 } },
      m(msg("Couldn't search messages.")),
    );
    return result?.found ?? [];
  };

  const resolveDestinationGroupId = async (
    destination: ForwardDestination,
  ): Promise<string | undefined> => {
    if (destination._tag === "conversation") return destination.channel.groupId;
    const started = await run(
      { _tag: "startDm", people: [destination.person.pubkey] },
      m(msg("Couldn't start direct message.")),
    );
    return started?.groupId;
  };

  const forwardTo = async (destination: ForwardDestination) => {
    if (forwardingMessage === null || groupId === null) return;
    const targetGroupId = await resolveDestinationGroupId(destination);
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
      m(msg("Couldn't forward the message.")),
    );
    if (done !== null) {
      forwardOperations.current.delete(forwardKey);
      setForwardingMessage(null);
      showBriefToast(m(msg("Forwarded")));
    }
  };

  const shareFileTo = async (destination: ForwardDestination) => {
    if (sharingAttachment === null || groupId === null) return;
    const destinationGroupId = await resolveDestinationGroupId(destination);
    if (destinationGroupId === undefined) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingFileShare,
      {
        environmentId,
        input: {
          sourceGroupId: groupId,
          destinationGroupId,
          attachment: sharingAttachment,
          clientOperationId: newClientOperationId(),
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") {
      setSharingAttachment(null);
      showBriefToast(m(msg("File shared")));
      return;
    }
    setFailure(
      teamRelayFailure(Cause.squash(result.cause)) ?? m(msg("Could not share that file.")),
    );
  };

  const confirmDelete = async (message: TeamRelayChatMessage) => {
    if (groupId === null) return;
    const confirmed = await confirmAlert({
      title: m(msg("Delete for everyone?")),
      message: m(
        msg(
          "People in this conversation won't see it any more. Your organization keeps the original for its records.",
        ),
      ),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    await run(
      {
        _tag: "delete",
        groupId,
        eventId: message.id,
        clientOperationId: newClientOperationId(),
      },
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
        prefs={synced ? { ...prefs, notifyOverrides: effectiveNotifyOverrides } : prefs}
        isMutedOverride={isMuted}
        isPinnedOverride={isPinned}
        syncedMuteOnly={sidebarOn}
        initialSearchQuery={initialSearchQuery}
        onClose={() => {
          setSettingsOpen(false);
          setInitialSearchQuery(undefined);
        }}
        onToggleMute={toggleMute}
        onTogglePin={togglePin}
        onChooseNotify={(level) => {
          applyNitroNotifyChoice({
            sidebarOn,
            synced: synced !== null,
            key: props.conversationKey,
            level,
            deviceOverride: prefs.notifyOverrides[props.conversationKey],
            syncMute,
            updateLocalLevel: (nextLevel) =>
              updateConversationNotifyLevel({
                key: props.conversationKey,
                kind: conversationKind,
                global: "dms-and-mentions",
                level: nextLevel,
              }),
            onLoading: () =>
              showBriefToast(m(msg("Ping is still loading your sidebar. Try again in a moment."))),
          });
        }}
        onSearch={searchConversation}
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

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: rootId === null ? title : m(msg({ context: "screen title" })`Thread`) }}
        menu={
          rootId === null
            ? {
                title: m(msg("Conversation settings")),
                items: [
                  {
                    id: "settings",
                    icon: "magnifyingglass",
                    title: m(msg("Conversation settings & search")),
                    onPress: () => setSettingsOpen(true),
                  },
                  {
                    id: "mute",
                    icon: isMuted ? "bell" : "bell.slash",
                    title: isMuted ? m(msg("Unmute")) : m(msg("Mute")),
                    onPress: toggleMute,
                  },
                  {
                    id: "pin",
                    icon: isPinned ? "pin.slash" : "pin",
                    title: isPinned ? m(msg("Unpin conversation")) : m(msg("Pin conversation")),
                    onPress: togglePin,
                  },
                ],
              }
            : openThreadFollow.available
              ? {
                  title: m(msg("Thread options")),
                  items: [
                    {
                      id: "follow",
                      icon: openThreadFollow.following ? "bell.slash" : "bell",
                      title: openThreadFollow.following
                        ? m(msg("Unfollow thread"))
                        : m(msg("Follow thread")),
                      onPress: openThreadFollow.toggle,
                    },
                  ],
                }
              : undefined
        }
      />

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
              draft={draft}
              changeDraft={changeDraft}
              composerKey={composerKey}
              bumpComposerKey={() => setComposerKey((key) => key + 1)}
              replyingTo={replyingTo}
              setReplyingTo={setReplyingTo}
              editing={editing}
              setEditing={setEditing}
              stagedAttachments={stagedAttachments}
              setStagedAttachments={setStagedAttachments}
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
                    ? (pinned) => {
                        void runAtomCommand(
                          appAtomRegistry,
                          teamRelayEnvironment.pingPinsSet,
                          {
                            environmentId,
                            input: { groupId, eventId: item.message.id, pinned },
                          },
                          { reportFailure: false },
                        ).then((result) => {
                          if (result._tag === "Success") {
                            appAtomRegistry.refresh(
                              teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
                            );
                            showBriefToast(pinned ? m(msg("Pinned")) : m(msg("Unpinned")));
                          } else {
                            showBriefToast(
                              teamRelayFailure(Cause.squash(result.cause)) ??
                                m(msg("Could not update pin.")),
                            );
                          }
                        });
                      }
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
                  const saved = flipSavedMessage({
                    ...messageReference({
                      message: item.message,
                      conversationKey: props.conversationKey,
                      overview,
                    }),
                    savedAt: Date.now(),
                  });
                  showBriefToast(saved ? m(msg("Saved")) : m(msg("Removed from saved")));
                }}
                onEdit={() => {
                  setReplyingTo(null);
                  setEditing(item.message);
                  changeDraft(item.message.content);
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
