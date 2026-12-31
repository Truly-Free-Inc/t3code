import { useAtomValue } from "@effect/atom-react";
import {
  activityRows,
  type ActivityFilter,
  type ActivityRow,
} from "@t3tools/client-runtime/state/ping-inbox";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import { displayName, messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { activityRead, inboxPageSize, readAll } from "@t3tools/contracts/pingInbox";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayPersonCard } from "@t3tools/contracts/teamRelayPeople";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import { PingAvatar, type PingAvatarFace } from "./PingAvatar.tsx";
import { usePingInboxUpdate } from "./pingInboxUpdate.ts";
import { showBriefToast, usePingFeature } from "./pingSidebarStorage.ts";

const NO_LATER_DOC = Atom.make((): PingStateEntries<"later"> | null => null);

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
 * Synced Ping Activity inbox (last 30 days: mentions, reactions, thread replies, channel adds,
 * and due reminders when `later` is on). Mounted only while `pingFeatures.activity` is on.
 */
export function PingActivityView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly cards: ReadonlyArray<TeamRelayPersonCard> | undefined;
  readonly onOpen: (conversationKey: string, thread?: string) => void;
}) {
  const { environmentId, overview, cards, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const allowed = useAtomValue(teamRelayEnvironment.updatePingState.permissionAtom(environmentId));
  const laterEnabled = usePingFeature(environmentId, "later");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [localLimit, setLocalLimit] = useState(inboxPageSize("activity"));
  const [loadingOlder, setLoadingOlder] = useState(false);

  const inboxInput = {
    view: "activity" as const,
    filter,
    ...(filter === "apps"
      ? { bots: overview.people.filter((person) => person.bot).map((person) => person.pubkey) }
      : {}),
  };
  const inboxAtom = teamRelayEnvironment.pingInbox({ environmentId, input: inboxInput });
  const inboxResult = useAtomValue(inboxAtom);
  const entries = useAtomValue(teamRelayEnvironment.pingDocument(environmentId, "activity"));
  const later = useAtomValue(
    laterEnabled ? teamRelayEnvironment.pingDocument(environmentId, "later") : NO_LATER_DOC,
  );
  const update = usePingInboxUpdate(environmentId);
  const now = useSecondClock(laterEnabled, (ms) => Math.floor(ms / 30_000) * 30_000);

  if (!allowed) {
    return (
      <ListMessage
        icon="bell.slash"
        title={m(msg("You don't have access to this inbox."))}
        detail={m(msg("Activity from the last 30 days. Confidential messages are excluded."))}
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

  const limit = Math.max(localLimit, data?.activity.length ?? 0);
  const rows =
    data && data.me === overview.me ? activityRows(data, overview, filter, later, now) : [];
  const avatarOf = messageAvatars(overview.people, cards);

  const mark = (id: string, read: boolean) =>
    void update({ doc: "activity", changes: [{ id, value: { read } }] });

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

  const filterOptions: ReadonlyArray<{ readonly value: ActivityFilter; readonly label: string }> = [
    { value: "all", label: m(msg("All")) },
    { value: "mentions", label: m(msg("Mentions")) },
    { value: "threads", label: m(msg("Threads")) },
    { value: "reactions", label: m(msg("Reactions")) },
    { value: "apps", label: m(msg("Apps")) },
  ];

  return (
    <View layout={{ gap: 12 }}>
      <Text fontSize={13} color={theme.muted} numberOfLines={0}>
        {m(msg("Activity from the last 30 days. Confidential messages are excluded."))}
      </Text>
      <SegmentedControl
        compact
        options={filterOptions}
        selected={filter}
        onSelect={(next) => {
          setFilter(next);
          setLocalLimit(inboxPageSize("activity"));
        }}
      />
      {entries ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            label={m(msg("Mark all read"))}
            onPress={() => void update(readAll(entries, Date.now()))}
          />
        </View>
      ) : null}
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
      ) : rows.length === 0 ? (
        <ListMessage
          icon="bell"
          title={m(msg("No recent activity here."))}
          detail={m(msg("Activity from the last 30 days. Confidential messages are excluded."))}
        />
      ) : (
        <GroupedSection>
          {rows.slice(0, limit).map((row) => (
            <ActivityRowItem
              key={row.id}
              row={row}
              overview={overview}
              avatar={row.kind === "reminder" ? null : avatarOf(row.author)}
              read={activityRead(entries, row)}
              onMark={mark}
              onOpen={onOpen}
            />
          ))}
        </GroupedSection>
      )}
      {data && (data.hasMore || rows.length > limit) ? (
        <Button
          compact
          label={loadingOlder ? m(msg("Loading…")) : m(msg("Load older"))}
          disabled={loadingOlder}
          onPress={() =>
            data.hasMore ? void loadOlder() : setLocalLimit(limit + inboxPageSize("activity"))
          }
        />
      ) : null}
    </View>
  );
}

function ActivityRowItem(props: {
  readonly row: ActivityRow;
  readonly overview: TeamRelayChatOverview;
  readonly avatar: PingAvatarFace | null;
  readonly read: boolean;
  readonly onMark: (id: string, read: boolean) => void;
  readonly onOpen: (conversationKey: string, thread?: string) => void;
}) {
  const { row, overview, avatar, read, onMark, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const who = row.kind === "reminder" ? "" : displayName(row.author, overview.people);
  const key = row.kind === "reminder" ? row.conversationKey : `g:${row.groupId}`;
  const where = key ? channelLabel(key.slice(2), overview) : "";
  const label =
    row.kind === "reminder"
      ? m(msg("Reminder"))
      : row.kind === "reaction"
        ? m(msg`${{ name: who }} reacted ${{ emoji: row.reaction ?? "" }}`)
        : row.kind === "mention"
          ? m(msg`${{ name: who }} mentioned you`)
          : row.kind === "invite"
            ? m(msg`${{ name: who }} added you`)
            : m(msg`${{ name: who }} replied`);
  const toggleLabel = read ? m(msg("Mark unread")) : m(msg("Mark read"));

  const handleOpen = () => {
    if (!read) onMark(row.id, true);
    if (!key) return;
    const thread = row.kind !== "reminder" && row.inThread ? row.rootId : undefined;
    onOpen(key, thread);
  };

  return (
    <ContextMenu
      items={[{ id: "toggle-read", title: toggleLabel }]}
      onSelect={() => onMark(row.id, !read)}
    >
      <Pressable
        onPress={handleOpen}
        layout={{ flexDirection: "row", alignItems: "flex-start", padding: 12, gap: 10 }}
      >
        {avatar === null ? (
          <View
            layout={{ width: 34, height: 34, alignItems: "center", justifyContent: "center" }}
            style={{ background: theme.subtle, cornerRadius: 17 }}
          >
            <Icon name="alarm" size={18} color={theme.muted} />
          </View>
        ) : (
          <PingAvatar avatar={avatar} size={34} />
        )}
        <View layout={{ flex: 1, gap: 3 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {!read ? (
              <View
                layout={{ width: 8, height: 8 }}
                style={{ background: theme.primary, cornerRadius: 4 }}
              />
            ) : null}
            {where ? (
              <Text fontSize={12} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
                {where}
              </Text>
            ) : (
              <View layout={{ flex: 1 }} />
            )}
            <RelativeTimeText
              timestamp={new Date(row.at).toISOString()}
              fontSize={12}
              color={theme.muted}
            />
          </View>
          <Text
            fontSize={15}
            fontWeight={read ? "regular" : "semibold"}
            color={theme.foreground}
            numberOfLines={2}
          >
            {label}
          </Text>
          {row.text ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={2}>
              {row.text}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </ContextMenu>
  );
}
