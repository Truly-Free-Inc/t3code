import { useAtomValue } from "@effect/atom-react";
import {
  inboxPeople,
  participates,
  saveThreadRead,
} from "@t3tools/client-runtime/state/ping-inbox";
import { nextPingRow } from "@t3tools/client-runtime/state/ping-sidebar";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isTeamRelayError, teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  channelTimeline,
  mergeConversation,
  messagingConversationLevel,
  newClientOperationId,
  type MessagingTimelineItem,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import type {
  ForwardDestination,
  MessagingConversationPrefs,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MessagingConversationNotify } from "@t3tools/contracts/settings";
import type {
  PingStateEntries,
  PingStateUpdate,
  PingThreadState,
} from "@t3tools/contracts/pingState";
import type {
  TeamRelayAttachment,
  TeamRelayChatAction,
  TeamRelayChatActionResult,
  TeamRelayChatHistory,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayChatSearchHit,
  TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import type { StackNavigationProp } from "nitro-ui-navigation";

import { useMessages, type MessageResolver } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import {
  useHardwareKeyboardCommand,
  type HardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";
import { flipConversationMute, updateConversationNotifyLevel } from "./messagingPrefsStore.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import {
  getDrawnPingSections,
  markAllPingRead,
  requestPingView,
  showBriefToast,
  usePingFeature,
} from "./pingSidebarStorage.ts";
import { applyNitroMuteChoice, applyNitroNotifyChoice } from "./pingSidebarStorage.logic.ts";

const NO_THREADS_DOC = Atom.make((): PingStateEntries<"threads"> | null => null);
const NO_THREAD_ENTRY = Atom.make(
  (): { readonly value: PingThreadState; readonly updatedAt: number } | null => null,
);
const NO_THREAD_READ = Atom.make(
  (): { readonly value: { readonly readAt?: number }; readonly updatedAt: number } | null => null,
);

/** Runs a `pingStateUpdate` for Activity or Threads, surfacing failures via toast. */
export function usePingInboxUpdate(environmentId: EnvironmentId) {
  const m = useMessages();
  return useCallback(
    async (
      input: PingStateUpdate,
      retryConflict = false,
    ): Promise<"saved" | "conflict" | "failed"> => {
      const result = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.updatePingState,
        { environmentId, input },
        { reportFailure: false },
      );
      if (result._tag !== "Failure") return "saved";
      const error = squashAtomCommandFailure(result);
      if (retryConflict && isTeamRelayError(error) && error.reason === "conflict") {
        return "conflict";
      }
      showBriefToast(teamRelayFailure(error) ?? m(msg("The request failed.")));
      return "failed";
    },
    [environmentId, m],
  );
}

/**
 * Follow state, toggle action, and automatic synced read-position advancement for a single
 * Ping thread. Subscribes only while the `threads` flag is on.
 */
export function usePingThreadFollow(input: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string | null;
  readonly rootId: string | null;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly overview: TeamRelayChatOverview;
  /** True while the user has this thread open on screen (advances synced readAt). */
  readonly openInThread: boolean;
}) {
  const { environmentId, groupId, rootId, items, overview, openInThread } = input;
  const enabled = usePingFeature(environmentId, "threads") && groupId !== null && rootId !== null;
  const allowed = useAtomValue(teamRelayEnvironment.updatePingState.permissionAtom(environmentId));
  const id = enabled ? `${groupId}:${rootId}` : "";
  const entryAtom = enabled
    ? teamRelayEnvironment.pingEntry(environmentId, "threads", id)
    : NO_THREAD_ENTRY;
  const readAtom = enabled
    ? teamRelayEnvironment.pingEntry(environmentId, "threads", `read:${id}`)
    : NO_THREAD_READ;
  const entry = useAtomValue(entryAtom);
  const importedRead = useAtomValue(readAtom);
  const ready = useAtomValue(
    enabled ? teamRelayEnvironment.pingDocument(environmentId, "threads") : NO_THREADS_DOC,
    Boolean,
  );
  const update = usePingInboxUpdate(environmentId);

  const threadMessages = enabled
    ? items.flatMap((item) =>
        item.kind === "message" && (item.id === rootId || item.message.rootId === rootId)
          ? [item.message]
          : [],
      )
    : [];
  const following =
    enabled && (entry?.value.follow ?? participates(inboxPeople(overview).mine, threadMessages));
  const lastAt = threadMessages.at(-1)?.createdAt;
  const readAt = Math.max(entry?.value.readAt ?? 0, importedRead?.value.readAt ?? 0);
  const attempted = useRef<number | null>(null);

  const markRead = useEffectEvent((at: number) => {
    if (!enabled || attempted.current === at) return;
    attempted.current = at;
    void saveThreadRead(
      id,
      at,
      () => appAtomRegistry.get(entryAtom),
      (change, retry) => update({ doc: "threads", changes: [change] }, retry),
    );
  });

  useEffect(() => {
    if (enabled && allowed && ready && openInThread && lastAt && lastAt * 1000 > readAt) {
      markRead(lastAt * 1000);
    }
  }, [allowed, enabled, lastAt, openInThread, readAt, ready]);

  const toggle = () => {
    if (!enabled || !allowed || !ready) return;
    void update({
      doc: "threads",
      changes: [
        { id, value: { follow: !following, readAt: Math.max(readAt, (lastAt ?? 0) * 1000) } },
      ],
    });
  };

  return {
    available: enabled && allowed && ready,
    following,
    toggle,
  };
}

export { buildThreadFollowIndex, threadFollowForMessage } from "./pingSidebarStorage.logic.ts";

/**
 * Finds `messageId` in the already-loaded conversation pages, loading up to `maxPages` older
 * pages when needed. Returns whether the message is in the channel timeline, inside a thread, or
 * not found, along with any newly loaded pages to merge into state.
 */
export async function findOrLoadConversationMessage(input: {
  readonly environmentId: EnvironmentId;
  readonly conversation: TeamRelayConversation;
  readonly rootId: string | null;
  readonly messageId: string;
  readonly newest: TeamRelayChatHistory | null;
  readonly older: ReadonlyArray<TeamRelayChatHistory>;
  readonly live: TeamRelayLiveState | null;
  readonly maxPages?: number;
}): Promise<{
  readonly pages: ReadonlyArray<TeamRelayChatHistory>;
  readonly target:
    | { readonly _tag: "channel" }
    | { readonly _tag: "thread"; readonly rootId: string }
    | null;
}> {
  const locate = (merged: ReadonlyArray<MessagingTimelineItem>) => {
    const timeline = channelTimeline(merged);
    if (timeline.some((entry) => entry.id === input.messageId)) {
      return { _tag: "channel" as const };
    }
    const reply = merged.find(
      (entry) => entry.kind === "message" && entry.message.id === input.messageId,
    );
    if (reply?.kind === "message" && reply.message.rootId) {
      return { _tag: "thread" as const, rootId: reply.message.rootId };
    }
    return null;
  };

  let pages = [...input.older];
  let page = pages.at(-1) ?? input.newest;
  let merged = mergeConversation(
    input.newest === null ? pages : [input.newest, ...pages],
    input.live,
  );
  let target = locate(merged);
  let attempts = 0;
  const cap = input.maxPages ?? 8;
  const historyInput = {
    conversation: input.conversation,
    ...(input.rootId !== null ? { threadRootId: input.rootId } : {}),
  };

  while (target === null && page?.hasMore === true && attempts < cap) {
    attempts += 1;
    const oldest = merged.find(
      (entry) => entry.kind === "message" && entry.message.id !== input.rootId,
    );
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatHistoryPage,
      {
        environmentId: input.environmentId,
        input: {
          ...historyInput,
          ...(oldest?.kind === "message" ? { before: oldest.message.createdAt } : {}),
          ...(page.nextCursor ? { cursor: page.nextCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    if (result._tag !== "Success") break;
    pages.push(result.value);
    page = result.value;
    merged = mergeConversation(
      input.newest === null ? pages : [input.newest, ...pages],
      input.live,
    );
    target = locate(merged);
  }

  return { pages, target };
}

/** Wires iPad/Android hardware keyboard shortcuts for an open Ping conversation. */
export function usePingConversationShortcuts(input: {
  readonly environmentId: EnvironmentId;
  readonly scope: string;
  readonly conversationKey: string;
  readonly active: boolean;
  readonly sidebarOn: boolean;
  readonly shortcutsOn: boolean;
  readonly activityOn: boolean;
  readonly threadsOn: boolean;
  readonly filesOn: boolean;
  readonly searchOn: boolean;
  readonly onOpenSwitcher: () => void;
  readonly navigation: StackNavigationProp<DetailRoutes>;
}): void {
  const {
    environmentId,
    scope,
    conversationKey,
    active,
    sidebarOn,
    shortcutsOn,
    activityOn,
    threadsOn,
    filesOn,
    searchOn,
    onOpenSwitcher,
    navigation,
  } = input;
  const m = useMessages();
  const enabledShortcuts: HardwareKeyboardCommand[] = [];
  if (active) {
    if (sidebarOn || shortcutsOn) enabledShortcuts.push("pingPrevious", "pingNext");
    if (shortcutsOn) {
      enabledShortcuts.push("pingPreviousUnread", "pingNextUnread", "pingMarkAllRead");
    }
    if (activityOn || threadsOn || filesOn) enabledShortcuts.push("pingViewAll");
    if (activityOn) enabledShortcuts.push("pingViewActivity");
    if (threadsOn) enabledShortcuts.push("pingViewThreads");
    if (filesOn) enabledShortcuts.push("pingViewFiles");
    if (searchOn) enabledShortcuts.push("pingSwitcher");
  }

  useHardwareKeyboardCommand(enabledShortcuts, (command) => {
    if (command === "pingSwitcher") {
      onOpenSwitcher();
      return true;
    }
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
    const target = nextPingRow(sections, conversationKey, step, unreadOnly);
    if (target) {
      navigation.replace("MessagingConversation", {
        environmentId,
        conversationKey: target.key,
      });
    }
    return true;
  });
}

/** Pins or unpins a message in a channel, refreshing overview and showing feedback via toast. */
export async function togglePingMessagePin(input: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly eventId: string;
  readonly pinned: boolean;
  readonly m: MessageResolver;
}): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.pingPinsSet,
    {
      environmentId: input.environmentId,
      input: { groupId: input.groupId, eventId: input.eventId, pinned: input.pinned },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    appAtomRegistry.refresh(
      teamRelayEnvironment.chatOverview({ environmentId: input.environmentId, input: {} }),
    );
    showBriefToast(input.pinned ? input.m(msg("Pinned")) : input.m(msg("Unpinned")));
  } else {
    showBriefToast(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? input.m(msg("Could not update pin.")),
    );
  }
}

/** Shares an existing Ping file attachment to another group; returns null on success or error text. */
export async function sharePingFileToGroup(input: {
  readonly environmentId: EnvironmentId;
  readonly sourceGroupId: string;
  readonly destinationGroupId: string;
  readonly attachment: TeamRelayAttachment;
  readonly m: MessageResolver;
}): Promise<string | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.pingFileShare,
    {
      environmentId: input.environmentId,
      input: {
        sourceGroupId: input.sourceGroupId,
        destinationGroupId: input.destinationGroupId,
        attachment: input.attachment,
        clientOperationId: newClientOperationId(),
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    showBriefToast(input.m(msg("File shared")));
    return null;
  }
  return (
    teamRelayFailure(squashAtomCommandFailure(result)) ?? input.m(msg("Could not share that file."))
  );
}

/** Resolves a forward/share picker destination to its target groupId, starting a DM if needed. */
export async function resolveForwardDestinationGroupId(
  destination: ForwardDestination,
  run: (input: TeamRelayChatAction, fallback: string) => Promise<TeamRelayChatActionResult | null>,
  m: MessageResolver,
): Promise<string | undefined> {
  if (destination._tag === "conversation") return destination.channel.groupId;
  const started = await run(
    { _tag: "startDm", people: [destination.person.pubkey] },
    m(msg("Couldn't start direct message.")),
  );
  return started?.groupId;
}

/** Legacy in-conversation search used when `pingFeatures.search` is turned off. */
export async function searchLegacyPingConversation(input: {
  readonly groupId: string | null;
  readonly conversationKey: string;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly query: string;
  readonly run: (
    action: TeamRelayChatAction,
    fallback: string,
  ) => Promise<TeamRelayChatActionResult | null>;
  readonly m: MessageResolver;
}): Promise<ReadonlyArray<TeamRelayChatSearchHit>> {
  if (input.groupId === null) {
    const lower = input.query.toLowerCase();
    return input.items.flatMap((item) =>
      item.kind === "message" && item.message.content.toLowerCase().includes(lower)
        ? [{ groupId: input.conversationKey, message: item.message }]
        : [],
    );
  }
  const result = await input.run(
    { _tag: "search", search: { query: input.query, groupIds: [input.groupId], limit: 50 } },
    input.m(msg("Couldn't search messages.")),
  );
  return result?.found ?? [];
}

/** Loads the next older history page for a conversation or thread; returns null on failure. */
export async function loadOlderPingHistoryPage(input: {
  readonly environmentId: EnvironmentId;
  readonly conversation: TeamRelayConversation;
  readonly rootId: string | null;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly lastPage: TeamRelayChatHistory | null;
}): Promise<TeamRelayChatHistory | null> {
  const oldest = input.items.find(
    (item) => item.kind === "message" && item.message.id !== input.rootId,
  );
  const result = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.chatHistoryPage,
    {
      environmentId: input.environmentId,
      input: {
        conversation: input.conversation,
        ...(input.rootId !== null ? { threadRootId: input.rootId } : {}),
        ...(oldest?.kind === "message" ? { before: oldest.message.createdAt } : {}),
        ...(input.lastPage?.nextCursor ? { cursor: input.lastPage.nextCursor } : {}),
      },
    },
    { reportFailure: false },
  );
  return result._tag === "Success" ? result.value : null;
}

/** Forwards a message to a channel or person (idempotently keyed in `operations`), returning true on success. */
export async function forwardPingMessage(input: {
  readonly sourceGroupId: string;
  readonly message: TeamRelayChatMessage;
  readonly destination: ForwardDestination;
  readonly operations: Map<string, string>;
  readonly run: (
    action: TeamRelayChatAction,
    fallback: string,
  ) => Promise<TeamRelayChatActionResult | null>;
  readonly m: MessageResolver;
}): Promise<boolean> {
  const targetGroupId = await resolveForwardDestinationGroupId(
    input.destination,
    input.run,
    input.m,
  );
  if (targetGroupId === undefined) return false;
  const forwardKey = `${input.message.id}:${targetGroupId}`;
  const operation = input.operations.get(forwardKey) ?? newClientOperationId();
  input.operations.set(forwardKey, operation);
  const done = await input.run(
    {
      _tag: "forward",
      sourceGroupId: input.sourceGroupId,
      eventId: input.message.id,
      groupId: targetGroupId,
      clientOperationId: operation,
    },
    input.m(msg("Couldn't forward the message.")),
  );
  if (done === null) return false;
  input.operations.delete(forwardKey);
  showBriefToast(input.m(msg("Forwarded")));
  return true;
}

/** Resolves a picker destination and shares an existing Ping file attachment into it. */
export async function sharePingFileToDestination(input: {
  readonly environmentId: EnvironmentId;
  readonly sourceGroupId: string;
  readonly destination: ForwardDestination;
  readonly attachment: TeamRelayAttachment;
  readonly run: (
    action: TeamRelayChatAction,
    fallback: string,
  ) => Promise<TeamRelayChatActionResult | null>;
  readonly m: MessageResolver;
}): Promise<string | null> {
  const destinationGroupId = await resolveForwardDestinationGroupId(
    input.destination,
    input.run,
    input.m,
  );
  if (destinationGroupId === undefined) return null;
  return sharePingFileToGroup({
    environmentId: input.environmentId,
    sourceGroupId: input.sourceGroupId,
    destinationGroupId,
    attachment: input.attachment,
    m: input.m,
  });
}

/** Resolves mute state and mute/notification choice handlers for a single Ping conversation. */
export function useNitroConversationMute(input: {
  readonly conversationKey: string;
  readonly conversationKind: "public" | "private" | "dm" | "confidential" | "t3_thread";
  readonly prefs: MessagingConversationPrefs;
  readonly effectiveNotifyOverrides: Readonly<Record<string, MessagingConversationNotify>>;
  readonly muteSyncOn: boolean;
  readonly muteSynced: boolean;
  readonly syncMute: (key: string, muted: boolean) => void;
}) {
  const m = useMessages();
  const loadingToast = () =>
    showBriefToast(m(msg("Ping is still loading your sidebar. Try again in a moment.")));
  const isMuted =
    messagingConversationLevel({
      key: input.conversationKey,
      kind: input.conversationKind,
      global: "dms-and-mentions",
      overrides: input.muteSynced ? input.effectiveNotifyOverrides : input.prefs.notifyOverrides,
    }) === "nothing";
  const toggleMute = () => {
    applyNitroMuteChoice({
      sidebarOn: input.muteSyncOn,
      synced: input.muteSynced,
      key: input.conversationKey,
      nextMuted: !isMuted,
      syncMute: input.syncMute,
      flipLocal: () =>
        flipConversationMute({
          key: input.conversationKey,
          kind: input.conversationKind,
          global: "dms-and-mentions",
        }),
      onLoading: loadingToast,
    });
  };
  const onChooseNotify = (level: MessagingConversationNotify) => {
    applyNitroNotifyChoice({
      sidebarOn: input.muteSyncOn,
      synced: input.muteSynced,
      key: input.conversationKey,
      level,
      deviceOverride: input.prefs.notifyOverrides[input.conversationKey],
      syncMute: input.syncMute,
      updateLocalLevel: (nextLevel) =>
        updateConversationNotifyLevel({
          key: input.conversationKey,
          kind: input.conversationKind,
          global: "dms-and-mentions",
          level: nextLevel,
        }),
      onLoading: loadingToast,
    });
  };
  return { isMuted, toggleMute, onChooseNotify };
}

/** Asks for confirmation before deleting a Ping message for everyone. */
export function confirmDeletePingMessage(m: MessageResolver): Promise<boolean> {
  return confirmAlert({
    title: m(msg("Delete for everyone?")),
    message: m(
      msg(
        "People in this conversation won't see it any more. Your organization keeps the original for its records.",
      ),
    ),
    confirmTitle: m(msg("Delete")),
    destructive: true,
  });
}

/** Builds the top-right NavigationBar menu for a Ping conversation or thread screen. */
export function buildConversationNavMenu(input: {
  readonly rootId: string | null;
  readonly isMuted: boolean;
  readonly isPinned: boolean;
  readonly canSummarize: boolean;
  readonly searchOn?: boolean;
  readonly threadFollowAvailable: boolean;
  readonly threadFollowing: boolean;
  readonly onOpenSettings: () => void;
  readonly onOpenSearch?: () => void;
  readonly onToggleMute: () => void;
  readonly onTogglePin: () => void;
  readonly onOpenSummary: () => void;
  readonly onToggleThreadFollow: () => void;
  readonly m: MessageResolver;
}) {
  const { m } = input;
  if (input.rootId === null) {
    return {
      title: m(msg("Conversation settings")),
      items: [
        ...(input.searchOn && input.onOpenSearch
          ? [
              {
                id: "search",
                icon: "magnifyingglass",
                title: m(msg("Search Ping")),
                onPress: input.onOpenSearch,
              },
            ]
          : []),
        {
          id: "settings",
          icon: input.searchOn ? "gearshape" : "magnifyingglass",
          title: input.searchOn
            ? m(msg("Conversation settings"))
            : m(msg("Conversation settings & search")),
          onPress: input.onOpenSettings,
        },
        {
          id: "mute",
          icon: input.isMuted ? "bell" : "bell.slash",
          title: input.isMuted ? m(msg("Unmute")) : m(msg("Mute")),
          onPress: input.onToggleMute,
        },
        ...(input.canSummarize
          ? [
              {
                id: "summarize",
                icon: "sparkles",
                title: m(msg("Summarize")),
                onPress: input.onOpenSummary,
              },
            ]
          : []),
        {
          id: "pin",
          icon: input.isPinned ? "pin.slash" : "pin",
          title: input.isPinned ? m(msg("Unpin conversation")) : m(msg("Pin conversation")),
          onPress: input.onTogglePin,
        },
      ],
    };
  }
  if (!input.threadFollowAvailable && !input.canSummarize) return undefined;
  return {
    title: m(msg("Thread options")),
    items: [
      ...(input.threadFollowAvailable
        ? [
            {
              id: "follow",
              icon: input.threadFollowing ? "bell.slash" : "bell",
              title: input.threadFollowing ? m(msg("Unfollow thread")) : m(msg("Follow thread")),
              onPress: input.onToggleThreadFollow,
            },
          ]
        : []),
      ...(input.canSummarize
        ? [
            {
              id: "summarize",
              icon: "sparkles",
              title: m(msg("Summarize thread")),
              onPress: input.onOpenSummary,
            },
          ]
        : []),
    ],
  };
}
