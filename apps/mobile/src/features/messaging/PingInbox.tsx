import { noDocument } from "./usePingMessages";
import { usePingFeatures } from "./messagingState";
import { usePresenceClock } from "./MessagingConversationHeader";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  activityRows,
  firstThreadVisit,
  inboxPeople,
  participates,
  saveThreadRead,
  threadReadMark,
  threadRows,
  type ActivityFilter,
  type InboxPage,
} from "@t3tools/client-runtime/state/ping-inbox";
import {
  pingActivity,
  pingScope,
  type PingActivity,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { displayName, messagingSections } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { activityRead, readAll } from "@t3tools/contracts/pingInbox";
import type { TeamRelayChatMessage, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay, usePingUpdate } from "./messagingState";

type Props = {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  open: (key: string, root?: string) => void;
};
const imported = new WeakSet<PingActivity>();

export function PingInbox(
  props: Props & { view: "activity" | "threads"; initialFilter: ActivityFilter },
) {
  const { environmentId, overview, view } = props;
  const gt = useGT();
  const [filter, setFilter] = useState(props.initialFilter);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const allowed = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const input = {
    view,
    filter,
    ...(filter === "apps"
      ? { bots: overview.people.filter((p) => p.bot).map((p) => p.pubkey) }
      : {}),
  };
  const page = useEnvironmentQuery(allowed ? relay.pingInbox({ environmentId, input }) : null);
  const older = useAtomCommand(relay.pingInboxOlder, { reportFailure: false });
  const error = page.error ?? (page.data && "error" in page.data ? page.data.error : null);
  const data =
    page.data && !("error" in page.data) && page.data.me === overview.me ? page.data : null;
  const load = async (inbox: InboxPage) => {
    setLoading(true);
    const result = await older({ environmentId, input: { subscriptionId: inbox.subscriptionId } });
    setFailure(chatFailure(result, gt`Couldn't load older messages.`));
    setLoading(false);
  };
  const filters: Record<ActivityFilter, string> = {
    all: gt`All`,
    mentions: gt`Mentions`,
    threads: gt`Threads`,
    reactions: gt`Reactions`,
    apps: gt`Apps`,
  };
  const footer = data?.hasMore ? (
    <Button
      size="compact"
      label={gt`Load older`}
      loading={loading}
      onPress={() => void load(data)}
    />
  ) : null;
  const titles = new Map(
    messagingSections(overview).flatMap((s) => s.rows.map((row) => [row.key, row.title] as const)),
  );
  if (!allowed) return <Text className="p-5">{gt`You don't have access to this inbox.`}</Text>;
  return (
    <View className="flex-1 gap-2 px-4">
      <Text className="text-xs text-foreground-muted">{gt`Last 30 days · Confidential messages excluded`}</Text>
      {view === "activity" ? (
        <View className="flex-row flex-wrap gap-1">
          {(Object.keys(filters) as ActivityFilter[]).map((id) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: filter === id }}
              onPress={() => setFilter(id)}
              className="px-2 py-3"
            >
              <Text
                className={
                  filter === id ? "font-t3-bold text-primary-text" : "text-foreground-muted"
                }
              >
                {filters[id]}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {failure ? (
        <Notice
          tone="danger"
          message={failure}
          onDismiss={() => setFailure(null)}
          dismissLabel={gt`Dismiss`}
        />
      ) : null}
      {error ? (
        <>
          <Text>{error}</Text>
          <Button label={gt`Retry`} onPress={page.refresh} />
        </>
      ) : !data ? (
        <ActivityIndicator />
      ) : view === "threads" ? (
        <Threads {...props} data={data} titles={titles} footer={footer} />
      ) : (
        <Activity {...props} data={data} filter={filter} titles={titles} footer={footer} />
      )}
    </View>
  );
}

type PageProps = Props & {
  data: InboxPage;
  titles: ReadonlyMap<string, string>;
  footer: React.ReactElement | null;
};

function Activity({
  environmentId,
  overview,
  open,
  data,
  filter,
  titles,
  footer,
}: PageProps & { filter: ActivityFilter }) {
  const gt = useGT();
  const entries = useAtomValue(relay.pingDocument(environmentId, "activity"));
  const on = usePingFeatures(environmentId);
  const later = useAtomValue(on("later") ? relay.pingDocument(environmentId, "later") : noDocument);
  const now = usePresenceClock();
  const update = usePingUpdate(environmentId);
  if (!entries) return <ActivityIndicator />;
  const rows = activityRows(data, overview, filter, later, now);
  const mark = (id: string, read: boolean) =>
    void update({ doc: "activity", changes: [{ id, value: { read } }] });
  return (
    <LegendList
      estimatedItemSize={88}
      renderScrollComponent={NativeScrollView}
      extraData={{ entries, overview, titles }}
      data={rows}
      keyExtractor={(r) => r.id}
      ListHeaderComponent={
        <Button
          label={gt`Mark all read`}
          size="compact"
          tone="text"
          onPress={() => void update(readAll(entries, Date.now()))}
        />
      }
      ListEmptyComponent={<Text className="py-5">{gt`No recent activity here.`}</Text>}
      ListFooterComponent={footer ?? undefined}
      renderItem={({ item }) => {
        if (item.kind === "reminder") {
          const read = activityRead(entries, item);
          return (
            <View className="flex-row items-center gap-2 py-3">
              <Pressable
                className="flex-1"
                accessibilityRole="button"
                disabled={!item.conversationKey}
                onPress={() => {
                  if (item.conversationKey) {
                    mark(item.id, true);
                    open(item.conversationKey);
                  }
                }}
              >
                <Text className="text-xs text-foreground-muted">{gt`Reminder`}</Text>
                <Text numberOfLines={3}>{item.text || gt`Saved message`}</Text>
              </Pressable>
              <Button
                label={read ? gt`Mark unread` : gt`Mark read`}
                size="compact"
                tone="text"
                onPress={() => mark(item.id, !read)}
              />
            </View>
          );
        }
        const name = displayName(item.author, overview.people);
        const read = activityRead(entries, item);
        const key = "g:" + item.groupId;
        const label =
          item.kind === "mention"
            ? gt`${{ name }} mentioned you`
            : item.kind === "invite"
              ? gt`${{ name }} added you`
              : item.kind === "reaction"
                ? gt`${{ name }} reacted ${{ emoji: item.reaction ?? "" }}`
                : gt`${{ name }} replied`;
        return (
          <View className="flex-row items-center border-b border-border-subtle py-3">
            <Pressable
              accessibilityRole="button"
              className="flex-1 gap-1"
              onPress={() => {
                if (!read) mark(item.id, true);
                open(key, item.rootId);
              }}
            >
              <Text className="text-xs text-foreground-muted">
                {titles.get(key)} · <RelativeTime timestamp={new Date(item.at).toISOString()} />
              </Text>
              <Text className={read ? "text-foreground" : "font-t3-bold text-primary-text"}>
                {label}
              </Text>
              {item.text ? <Text numberOfLines={2}>{item.text}</Text> : null}
            </Pressable>
            <Button
              label={read ? gt`Mark unread` : gt`Mark read`}
              tone="text"
              size="compact"
              onPress={() => mark(item.id, !read)}
            />
          </View>
        );
      }}
    />
  );
}

function Threads({ environmentId, overview, open, data, titles, footer }: PageProps) {
  const gt = useGT();
  const entries = useAtomValue(relay.pingDocument(environmentId, "threads"));
  const activity = useAtomValue(pingActivity(pingScope(environmentId, overview.me)));
  const update = usePingUpdate(environmentId);
  const start = useEffectEvent(async () => {
    if (!entries || imported.has(activity)) return;
    imported.add(activity);
    const input = firstThreadVisit(activity.read().threads, entries, Date.now());
    if (input.changes.length && (await update(input)) === "failed") imported.delete(activity);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bring prior session visits into the first synced Threads snapshot.
  useEffect(() => {
    if (entries) void start();
  }, [entries]);
  if (!entries) return <ActivityIndicator />;
  return (
    <LegendList
      estimatedItemSize={88}
      renderScrollComponent={NativeScrollView}
      extraData={{ entries, overview, titles }}
      data={threadRows(data, overview, entries)}
      keyExtractor={(r) => r.key}
      ListHeaderComponent={
        <Button
          label={gt`Mark all read`}
          size="compact"
          tone="text"
          onPress={() =>
            void update({ doc: "threads", changes: threadReadMark(entries, Date.now()) })
          }
        />
      }
      ListEmptyComponent={
        <Text className="py-5">{gt`Follow a thread or reply to see it here.`}</Text>
      }
      ListFooterComponent={footer ?? undefined}
      renderItem={({ item: { thread, unread, unreadCount, at } }) => (
        <Pressable
          className="gap-1 border-b border-border-subtle py-3"
          accessibilityRole="button"
          onPress={() => open("g:" + thread.groupId, thread.id)}
        >
          <Text className="font-t3-medium">
            {titles.get("g:" + thread.groupId)} ·{" "}
            <RelativeTime timestamp={new Date(at).toISOString()} />
          </Text>
          {unreadCount > 0 ? (
            <Text className="text-primary-text">{gt`${{ count: unreadCount }} unread`}</Text>
          ) : null}
          <Text numberOfLines={2}>
            {displayName(thread.author, overview.people)} · {thread.text || gt`Attachment`}
          </Text>
          {unread.map((r) => (
            <Text
              key={r.id}
              numberOfLines={2}
              className="border-l-2 border-primary pl-3 text-foreground-secondary"
            >
              {displayName(r.author, overview.people)} · {r.text || gt`Attachment`}
            </Text>
          ))}
        </Pressable>
      )}
    />
  );
}

export function ThreadFollow({
  environmentId,
  overview,
  groupId,
  rootId,
  messages,
  close,
}: Omit<Props, "open"> & {
  groupId: string;
  rootId: string;
  messages: readonly TeamRelayChatMessage[];
  close?: () => void;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const registry = useContext(RegistryContext);
  const allowed = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const ready = useAtomValue(relay.pingDocument(environmentId, "threads"), Boolean);
  const id = groupId + ":" + rootId;
  const atom = relay.pingEntry(environmentId, "threads", id);
  const entry = useAtomValue(atom);
  const separate = useAtomValue(relay.pingEntry(environmentId, "threads", "read:" + id));
  const update = usePingUpdate(environmentId);
  const read = Math.max(entry?.value.readAt ?? 0, separate?.value.readAt ?? 0);
  const thread = messages.filter((m) => m.id === rootId || m.rootId === rootId);
  const following = entry?.value.follow ?? participates(inboxPeople(overview).mine, thread);
  const at = (thread.at(-1)?.createdAt ?? 0) * 1000;
  const attempted = useRef(0);
  const mark = useEffectEvent(() => {
    if (attempted.current === at) return;
    attempted.current = at;
    void saveThreadRead(
      id,
      at,
      () => registry.get(atom),
      (change, retry) => update({ doc: "threads", changes: [change] }, retry),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync only replies visible in the focused thread, never a menu preview.
  useEffect(() => {
    if (!close && focused && ready && allowed && at > read) mark();
  }, [close, focused, ready, allowed, at, read]);
  if (!allowed || !ready) return null;
  return (
    <Button
      label={following ? gt`Unfollow thread` : gt`Follow thread`}
      size="compact"
      tone="text"
      onPress={() => {
        close?.();
        void update({
          doc: "threads",
          changes: [{ id, value: { follow: !following, readAt: Math.max(read, at) } }],
        });
      }}
    />
  );
}
