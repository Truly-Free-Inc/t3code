import { useAtomValue } from "@effect/atom-react";
import {
  inboxPeople,
  participates,
  saveThreadRead,
} from "@t3tools/client-runtime/state/ping-inbox";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isTeamRelayError, teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  channelTimeline,
  mergeConversation,
  type MessagingTimelineItem,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingStateEntries,
  PingStateUpdate,
  PingThreadState,
} from "@t3tools/contracts/pingState";
import type {
  TeamRelayChatHistory,
  TeamRelayChatOverview,
  TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast, usePingFeature } from "./pingSidebarStorage.ts";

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
