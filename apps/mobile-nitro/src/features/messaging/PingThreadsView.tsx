import { useAtomValue } from "@effect/atom-react";
import {
  firstThreadVisit,
  threadReadMark,
  threadRows,
} from "@t3tools/client-runtime/state/ping-inbox";
import type { PingActivity } from "@t3tools/client-runtime/state/ping-sidebar";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import { displayName, messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayPersonCard } from "@t3tools/contracts/teamRelayPeople";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import { PingAvatar } from "./PingAvatar.tsx";
import { usePingInboxUpdate } from "./pingInboxUpdate.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

const importedSessionThreads = new WeakSet<PingActivity>();

function channelLabel(groupId: string, overview: TeamRelayChatOverview): string {
  const channel = overview.channels.find((candidate) => candidate.groupId === groupId);
  if (!channel) return "";
  if (channel.kind === "dm") {
    const names = channel.members
      .filter((member) => member !== overview.me)
      .map((member) => displayName(member, overview.people));
    return names.length > 0 ? names.join(", ") : channel.name;
  }
  return `#${channel.name}`;
}

/**
 * Synced Ping Threads inbox (last 30 days + explicitly followed threads).
 * Mounted only while `pingFeatures.threads` is on.
 */
export function PingThreadsView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly activity: PingActivity;
  readonly cards: ReadonlyArray<TeamRelayPersonCard> | undefined;
  readonly onOpen: (conversationKey: string, thread: string) => void;
}) {
  const { environmentId, overview, activity, cards, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const allowed = useAtomValue(teamRelayEnvironment.updatePingState.permissionAtom(environmentId));
  const [loadingOlder, setLoadingOlder] = useState(false);

  const inboxAtom = teamRelayEnvironment.pingInbox({
    environmentId,
    input: { view: "threads" },
  });
  const inboxResult = useAtomValue(inboxAtom);
  const entries = useAtomValue(teamRelayEnvironment.pingDocument(environmentId, "threads"));
  const update = usePingInboxUpdate(environmentId);

  useEffect(() => {
    if (!allowed || !entries || importedSessionThreads.has(activity)) return;
    importedSessionThreads.add(activity);
    const initial = firstThreadVisit(activity.read().threads, entries, Date.now());
    if (initial.changes.length > 0) {
      void update(initial).then((result) => {
        if (result === "failed") importedSessionThreads.delete(activity);
      });
    }
  }, [activity, allowed, entries, update]);

  if (!allowed) {
    return (
      <ListMessage
        icon="bubble.left.and.bubble.right"
        title={m(msg("You don't have access to this inbox."))}
        detail={m(msg("Threads from the last 30 days. Confidential messages are excluded."))}
      />
    );
  }

  const rawInbox = AsyncResult.getOrElse(inboxResult, () => null);
  const data = rawInbox && !("error" in rawInbox) ? rawInbox : null;
  const error =
    inboxResult._tag === "Failure"
      ? formatQueryError(inboxResult.cause, m)
      : rawInbox && "error" in rawInbox
        ? rawInbox.error
        : null;

  const avatarOf = messageAvatars(overview.people, cards);
  const rows =
    data && entries && data.me === overview.me ? threadRows(data, overview, entries) : [];

  const loadOlder = async () => {
    if (!data?.hasMore || loadingOlder) return;
    setLoadingOlder(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingInboxOlder,
      { environmentId, input: { subscriptionId: data.subscriptionId } },
      { reportFailure: false },
    );
    setLoadingOlder(false);
    if (result._tag === "Failure") {
      showBriefToast(
        teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("The request failed.")),
      );
    }
  };

  return (
    <View layout={{ gap: 12 }}>
      <Text fontSize={13} color={theme.muted} numberOfLines={0}>
        {m(msg("Threads from the last 30 days. Confidential messages are excluded."))}
      </Text>
      {error ? (
        <View layout={{ gap: 8 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {error}
          </Text>
          <Button
            compact
            label={m(msg("Retry"))}
            onPress={() => appAtomRegistry.refresh(inboxAtom)}
          />
        </View>
      ) : !entries || !data || data.me !== overview.me ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : rows.length === 0 && !data.hasMore ? (
        <ListMessage
          icon="bubble.left.and.bubble.right"
          title={m(msg("No followed threads yet."))}
          detail={m(msg("Choose Follow thread on a message or join a thread by replying."))}
        />
      ) : (
        <>
          <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button
              compact
              label={m(msg("Mark all read"))}
              onPress={() =>
                void update({
                  doc: "threads",
                  changes: threadReadMark(entries, Date.now()),
                })
              }
            />
          </View>
          <GroupedSection>
            {rows.map(({ thread, key, unread, unreadCount, at }) => {
              const channel = overview.channels.find(
                (candidate) => candidate.groupId === thread.groupId,
              );
              return (
                <ContextMenu
                  key={key}
                  items={[{ id: "unfollow", title: m(msg("Unfollow thread")) }]}
                  onSelect={() => {
                    void update({
                      doc: "threads",
                      changes: [{ id: key, value: { follow: false, readAt: at } }],
                    });
                  }}
                >
                  <Pressable
                    onPress={() => onOpen(`g:${thread.groupId}`, thread.id)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      padding: 12,
                      gap: 10,
                    }}
                  >
                    <PingAvatar avatar={avatarOf(thread.author)} size={36} />
                    <View layout={{ flex: 1, gap: 4 }}>
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text
                          fontSize={14}
                          fontWeight="semibold"
                          color={theme.foreground}
                          numberOfLines={1}
                          layout={{ flex: 1 }}
                        >
                          {channelLabel(thread.groupId, overview)}
                        </Text>
                        {unreadCount > 0 ? (
                          <Text fontSize={12} fontWeight="semibold" color={theme.primary}>
                            {m(msg`${{ count: unreadCount }} unread`)}
                          </Text>
                        ) : null}
                        <RelativeTimeText
                          timestamp={new Date(at).toISOString()}
                          fontSize={12}
                          color={theme.muted}
                        />
                      </View>
                      <Text fontSize={14} color={theme.foreground} numberOfLines={2}>
                        {`${displayName(thread.author, overview.people)} · ${thread.text || m(msg("Attachment"))}`}
                      </Text>
                      {unread.length > 0 ? (
                        <View
                          layout={{ gap: 3, paddingLeft: 10, paddingTop: 2 }}
                          style={{ background: theme.subtle, cornerRadius: 8 }}
                        >
                          {unread.map((reply) => (
                            <Text
                              key={reply.id}
                              fontSize={13}
                              color={theme.secondary}
                              numberOfLines={2}
                            >
                              {`${displayName(reply.author, overview.people)} · ${reply.text || m(msg("Attachment"))}`}
                            </Text>
                          ))}
                        </View>
                      ) : null}
                      <Text fontSize={12} color={theme.primary}>
                        {channel?.archived ? m(msg("Open thread")) : m(msg("Open and reply"))}
                      </Text>
                    </View>
                  </Pressable>
                </ContextMenu>
              );
            })}
          </GroupedSection>
          {data.hasMore ? (
            <Button
              compact
              label={loadingOlder ? m(msg("Loading…")) : m(msg("Load older"))}
              disabled={loadingOlder}
              onPress={() => void loadOlder()}
            />
          ) : null}
        </>
      )}
    </View>
  );
}
