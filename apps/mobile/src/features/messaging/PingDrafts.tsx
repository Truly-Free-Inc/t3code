import { useAtomValue } from "@effect/atom-react";
import { draftDestination } from "@t3tools/client-runtime/state/ping-drafts";
import { editableMessage } from "@t3tools/client-runtime/state/ping-later";
import { draftId } from "@t3tools/client-runtime/state/ping-sidebar";
import { pingGroupMentionsIn } from "@t3tools/client-runtime/state/ping-mentions";
import {
  draftMentions,
  messagingSections,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingScheduledMessage, PingStateEntry } from "@t3tools/contracts/pingState";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { teamRelayEnvironment as relay } from "./messagingState";
import type { MessageViewProps } from "./PingLater";
import { PingTime } from "./PingTime";
import { useDraftWriter } from "./usePingDraft";
import { noDocument } from "./usePingMessages";

export function PingDrafts(props: MessageViewProps & { environmentId: EnvironmentId }) {
  const {
    messages: { scheduled, drafts, writing, activity, conflicts, setConflicts },
    overview,
    open,
    environmentId,
  } = props;
  const gt = useGT();
  const recent = useSyncExternalStore(activity.subscribe, activity.read);
  const scheduledItems = useAtomValue(
    scheduled ? relay.pingDocument(environmentId, "scheduled") : noDocument,
  );
  const writer = useDraftWriter(environmentId);
  const [selected, select] = useState<"drafts" | "sent" | "scheduled">("drafts");
  const tab = selected === "scheduled" && !scheduled ? "drafts" : selected;
  const [limit, more] = useState(30);
  const titles = new Map(
    messagingSections(overview).flatMap((s) => s.rows.map((r) => [r.key, r.title] as const)),
  );
  const tabs = { drafts: gt`Drafts`, scheduled: gt`Scheduled`, sent: gt`Sent` };
  const unsent = [
    ...[
      ...Object.values(writing ?? {}).filter((e) => !conflicts.has(e.id)),
      ...Array.from(drafts ? conflicts : [], ([id, value]) => ({
        id,
        value,
        updatedAt: value.updatedAt,
      })),
    ]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .flatMap(({ id, value, updatedAt }) =>
        value
          ? [
              {
                id,
                ...draftDestination(id),
                text: value.text || value.attachments.map((a) => a.name).join(", "),
                stamp: updatedAt,
              },
            ]
          : [],
      ),
    ...recent.drafts.flatMap((d) => {
      const id = draftId(d.key, d.rootId);
      if (drafts && !d.key.startsWith("c:")) return [];
      return [
        {
          ...d,
          id,
          text: d.key.startsWith("c:") ? "" : activity.drafts.get(id)?.text,
          stamp: null,
        },
      ];
    }),
  ];
  const sent = tab === "sent";
  const rows = Object.values(scheduledItems ?? {})
    .filter((e) => e.value && (e.value.state === "sent") === sent)
    .sort((a, b) => (sent ? b.updatedAt - a.updatedAt : a.value!.sendAt - b.value!.sendAt));
  const count = tab === "drafts" ? unsent.length : rows.length + (sent ? recent.sent.length : 0);
  const loading = tab === "drafts" ? drafts && !writing : scheduled && !scheduledItems;
  return (
    <ScreenScrollView contentContainerClassName="gap-3 px-4 pb-6">
      <View className="flex-row flex-wrap gap-2">
        {(["drafts", "scheduled", "sent"] as const).map((t) =>
          t === "scheduled" && !scheduled ? null : (
            <Button
              key={t}
              label={tabs[t]}
              size="compact"
              tone={t === tab ? "primary" : "secondary"}
              onPress={() => {
                select(t);
                more(30);
              }}
            />
          ),
        )}
      </View>
      {tab === "scheduled" ? (
        <Text>{gt`Connect to the computer that scheduled a message to edit or cancel it.`}</Text>
      ) : null}
      {loading ? (
        <ActivityIndicator />
      ) : count === 0 ? (
        <Text>{gt`No messages here yet.`}</Text>
      ) : null}
      {tab === "drafts"
        ? unsent.slice(0, limit).map((d) => (
            <View
              key={d.id}
              className="flex-row items-center gap-2 border-b border-border-subtle py-2"
            >
              <Pressable
                accessibilityRole="button"
                className="flex-1"
                onPress={() => open(d.key, d.rootId)}
              >
                <Text className="font-t3-medium text-primary-text">
                  {titles.get(d.key) ?? gt`Open conversation`}
                </Text>
                <Text numberOfLines={3}>
                  {d.key.startsWith("c:") ? gt`Confidential draft on this phone` : d.text}
                </Text>
              </Pressable>
              <Button
                size="compact"
                tone="text"
                label={gt`Discard`}
                onPress={() => {
                  if (conflicts.has(d.id))
                    setConflicts((before) => {
                      const next = new Map(before);
                      next.delete(d.id);
                      return next;
                    });
                  else if (d.stamp === null) activity.drafts.delete(d.id);
                  else
                    activity.drafts.queue.put(
                      { id: d.id, value: null, expectedUpdatedAt: d.stamp },
                      writer,
                    );
                }}
              />
            </View>
          ))
        : null}
      {sent
        ? recent.sent.map((d) => (
            <Pressable
              key={d.sentId}
              accessibilityRole="button"
              onPress={() => open(d.key, d.rootId)}
              className="border-b border-border-subtle py-2"
            >
              <Text className="font-t3-medium text-primary-text">
                {titles.get(d.key) ?? gt`Open conversation`}
              </Text>
              <Text numberOfLines={3}>{d.excerpt}</Text>
            </Pressable>
          ))
        : null}
      {tab !== "drafts"
        ? rows
            .slice(0, limit)
            .map((entry) => (
              <ScheduledRow
                key={entry.id}
                {...props}
                entry={entry}
                title={titles.get("g:" + entry.value!.groupId) ?? gt`Open conversation`}
              />
            ))
        : null}
      {(tab === "drafts" ? unsent.length : rows.length) > limit ? (
        <Button label={gt`Show more`} onPress={() => more(limit + 30)} />
      ) : null}
    </ScreenScrollView>
  );
}

function ScheduledRow({
  messages: { save },
  overview,
  entry,
  title,
  open,
}: MessageViewProps & { entry: PingStateEntry<"scheduled">; title: string }) {
  const gt = useGT();
  const message = entry.value!;
  const [text, edit] = useState<string | null>(null);
  const sent = message.state === "sent";
  const sending = message.state === "pending" && !!message.eventId;
  const own = message.hostKey === overview.me;
  const change = async (value: PingScheduledMessage | null) =>
    (await save({
      doc: "scheduled",
      changes: [{ id: entry.id, value, expectedUpdatedAt: entry.updatedAt }],
    })) === "saved";
  const hold = () => change({ ...message, holdUntil: Date.now() + 120000 });
  const renew = useEffectEvent(() => void hold());
  const holding = text !== null && message.state === "pending" && !sending;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- renew the host's two-minute send hold while editing.
  useEffect(() => {
    if (!holding) return;
    const timer = setInterval(renew, 60000);
    return () => clearInterval(timer);
  }, [holding]);
  const reschedule = (sendAt: number, content: string) => {
    const { mentions, groupMention, ...body } = editableMessage(message);
    const picked = overview.people.filter((p) => mentions?.includes(p.pubkey));
    const same = content === message.content;
    const remaining = same
      ? mentions
      : draftMentions(content, overview, picked).filter((key) => mentions?.includes(key));
    const keep =
      groupMention &&
      (same ||
        pingGroupMentionsIn(content, [{ kind: "everyone", handle: groupMention, count: 0 }], picked)
          .length);
    return change({
      ...body,
      content,
      sendAt,
      state: "pending",
      ...(remaining ? { mentions: remaining } : {}),
      ...(keep ? { groupMention } : {}),
    });
  };
  return (
    <View className="gap-2 border-b border-border-subtle py-3">
      <Pressable
        accessibilityRole="button"
        onPress={() => open("g:" + message.groupId, message.rootId)}
      >
        <Text className="font-t3-medium text-primary-text">{title}</Text>
        <Text className="text-xs text-foreground-muted">
          {sent && entry.updatedAt - message.sendAt >= 60000 ? gt`Sent late · ` : null}
          {new Date(sent ? entry.updatedAt : message.sendAt).toLocaleString()}
        </Text>
        <Text numberOfLines={4}>
          {message.content || message.attachments.map((a) => a.name).join(", ")}
        </Text>
      </Pressable>
      {message.state === "failed" ? (
        <Text className="text-danger-foreground">{message.error ?? gt`Could not send.`}</Text>
      ) : null}
      {message.retryAt ? (
        <Text>{gt`Retrying at ${{ time: new Date(message.retryAt).toLocaleTimeString() }}`}</Text>
      ) : sending ? (
        <Text>{gt`Sending…`}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-1">
        {own && !sent && !sending ? (
          <>
            <Button
              label={gt`Edit`}
              size="compact"
              onPress={async () => {
                if (message.state === "failed" || (await hold())) edit(message.content);
              }}
            />
            <Button
              label={gt`Send now`}
              size="compact"
              onPress={() => void reschedule(Date.now(), message.content)}
            />
          </>
        ) : null}
        {sent || !own || !sending || message.retryAt ? (
          <Button
            label={sent || !own ? gt`Remove` : gt`Cancel message`}
            size="compact"
            tone="text"
            onPress={() => void change(null)}
          />
        ) : null}
      </View>
      {text !== null && !sent && !sending ? (
        <PingTime
          initial={message.sendAt}
          close={() => edit(null)}
          choose={(at) => reschedule(at, text.trim())}
        >
          {holding ? (
            <Text>{gt`Sending is paused while you edit. If you close this sheet, the original message resumes within two minutes.`}</Text>
          ) : null}
          <AppTextInput
            className="min-h-12 rounded-xl bg-subtle px-3 text-foreground"
            accessibilityLabel={gt`Message`}
            multiline
            value={text}
            onChangeText={edit}
          />
        </PingTime>
      ) : null}
    </View>
  );
}
