import { useAtomValue } from "@effect/atom-react";
import { draftDestination } from "@t3tools/client-runtime/state/ping-drafts";
import { editableMessage } from "@t3tools/client-runtime/state/ping-later";
import { pingGroupMentionsIn } from "@t3tools/client-runtime/state/ping-mentions";
import {
  draftId,
  type PingActivity,
} from "@t3tools/client-runtime/state/ping-sidebar";
import {
  displayName,
  draftMentions,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingScheduledMessage,
  PingStateEntries,
  PingStateEntry,
} from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pickDate } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import { useNitroPingLaterActions } from "./pingLaterSync.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

const NO_DRAFTS = Atom.make((): PingStateEntries<"drafts"> | null => null);
const NO_SCHEDULED = Atom.make((): PingStateEntries<"scheduled"> | null => null);

type DraftsTab = "drafts" | "scheduled" | "sent";

function destinationTitle(
  conversationKey: string,
  overview: TeamRelayChatOverview,
  confidentialLabel: string,
  fallbackLabel: string,
): string {
  if (conversationKey.startsWith("c:")) return confidentialLabel;
  const channel = overview.channels.find(
    (candidate) => candidate.groupId === conversationKey.slice(2),
  );
  if (!channel) return fallbackLabel;
  if (channel.kind === "dm") {
    const names = channel.members
      .filter((member) => member !== overview.me)
      .map((member) => displayName(member, overview.people));
    return names.length > 0 ? names.join(", ") : channel.name;
  }
  return `#${channel.name}`;
}

/**
 * Synced Ping Drafts, Scheduled, and Sent view for Nitro.
 * Mounted when either `pingFeatures.drafts` or `pingFeatures.scheduledSend` is on.
 */
export function PingDraftsView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly activity: PingActivity;
  readonly onOpen: (conversationKey: string, thread?: string) => void;
}) {
  const { environmentId, overview, activity, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const { allowed, drafts, scheduled, saveDrafts } = useNitroPingLaterActions(environmentId);
  const recent = useSyncExternalStore(activity.subscribe, activity.read);
  const entries = useAtomValue(
    drafts ? teamRelayEnvironment.pingDocument(environmentId, "drafts") : NO_DRAFTS,
  );
  const messages = useAtomValue(
    scheduled ? teamRelayEnvironment.pingDocument(environmentId, "scheduled") : NO_SCHEDULED,
  );
  const [tab, setTab] = useState<DraftsTab>(drafts ? "drafts" : "scheduled");
  const [limit, setLimit] = useState(50);

  if (!allowed && !drafts) {
    return (
      <ListMessage
        icon="square.and.pencil"
        title={m(msg("You don't have access to this view."))}
        detail={m(msg("Drafts, scheduled messages, and recently sent items."))}
      />
    );
  }

  const selected: DraftsTab = tab === "scheduled" && !scheduled ? "drafts" : tab;
  const pending = Object.values(messages ?? {})
    .filter((entry) => entry.value && entry.value.state !== "sent")
    .sort((a, b) => a.value!.sendAt - b.value!.sendAt);
  const sentScheduled = Object.values(messages ?? {})
    .filter((entry) => entry.value?.state === "sent")
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const unsent = [
    ...Object.values(entries ?? {})
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .flatMap(({ id, value }) =>
        value
          ? [
              {
                id,
                ...draftDestination(id),
                text: value.text || value.attachments.map((file) => file.name).join(", "),
                synced: true,
              },
            ]
          : [],
      ),
    ...recent.drafts.flatMap((item) => {
      if (drafts && !item.key.startsWith("c:")) return [];
      const id = draftId(item.key, item.rootId);
      return [
        {
          ...item,
          id,
          text: item.key.startsWith("c:") ? "" : (activity.drafts.get(id)?.text ?? ""),
          synced: false,
        },
      ];
    }),
  ];

  const loading =
    (selected === "drafts" && drafts && !entries) ||
    (selected !== "drafts" && scheduled && !messages);
  const count =
    selected === "drafts"
      ? unsent.length
      : selected === "scheduled"
        ? pending.length
        : sentScheduled.length + recent.sent.length;

  const tabs: ReadonlyArray<{ readonly value: DraftsTab; readonly label: string }> = [
    { value: "drafts", label: m(msg("Drafts")) },
    ...(scheduled ? [{ value: "scheduled" as const, label: m(msg("Scheduled")) }] : []),
    { value: "sent", label: m(msg("Sent")) },
  ];

  return (
    <View layout={{ gap: 12 }}>
      <SegmentedControl
        compact
        options={tabs}
        selected={selected}
        onSelect={(next) => {
          setTab(next);
          setLimit(50);
        }}
      />

      {selected === "scheduled" ? (
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {m(
            msg(
              "Messages send when the computer that scheduled them is on. Connect to that computer to edit or cancel.",
            ),
          )}
        </Text>
      ) : null}

      {selected === "sent" ? (
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {scheduled
            ? m(msg("Sent this session and delivered scheduled messages."))
            : m(msg("Sent this session"))}
        </Text>
      ) : null}

      {loading ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : count === 0 ? (
        <ListMessage
          icon="square.and.pencil"
          title={m(msg("No messages here yet."))}
          detail=""
        />
      ) : null}

      {selected === "drafts" && unsent.length > 0 ? (
        <GroupedSection>
          {unsent.slice(0, limit).map((item) => {
            const label = destinationTitle(
              item.key,
              overview,
              m(msg("Confidential message")),
              m(msg("Conversation")),
            );
            return (
              <View
                key={item.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 12,
                  gap: 10,
                }}
              >
                <Pressable
                  onPress={() => onOpen(item.key, item.rootId)}
                  layout={{ flex: 1, gap: 3 }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.primary} numberOfLines={1}>
                    {`${label}${item.rootId ? ` · ${m(msg("Thread"))}` : ""}`}
                  </Text>
                  {item.text ? (
                    <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                      {item.text}
                    </Text>
                  ) : null}
                </Pressable>
                <Button
                  compact
                  label={m(msg("Discard"))}
                  onPress={() => {
                    if (item.synced && entries?.[item.id]) {
                      activity.drafts.queue.put(
                        {
                          id: item.id,
                          value: null,
                          expectedUpdatedAt: entries[item.id]!.updatedAt,
                        },
                        saveDrafts,
                      );
                    } else {
                      activity.drafts.delete(item.id);
                    }
                  }}
                />
              </View>
            );
          })}
        </GroupedSection>
      ) : null}

      {selected === "sent" && recent.sent.length > 0 ? (
        <GroupedSection>
          {recent.sent.map((item) => (
            <Pressable
              key={item.sentId ?? `${item.key}:${item.rootId ?? ""}`}
              onPress={() => onOpen(item.key, item.rootId)}
              layout={{ padding: 12, gap: 3 }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.primary} numberOfLines={1}>
                {`${destinationTitle(
                  item.key,
                  overview,
                  m(msg("Confidential message")),
                  m(msg("Conversation")),
                )}${item.rootId ? ` · ${m(msg("Thread"))}` : ""}`}
              </Text>
              {item.excerpt ? (
                <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                  {item.excerpt}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </GroupedSection>
      ) : null}

      {selected !== "drafts" && (selected === "scheduled" ? pending : sentScheduled).length > 0 ? (
        <GroupedSection>
          {(selected === "scheduled" ? pending : sentScheduled)
            .slice(0, limit)
            .map((entry) => (
              <ScheduledRow
                key={`${entry.id}:${entry.value!.state}:${entry.value!.eventId ?? ""}`}
                entry={entry}
                environmentId={environmentId}
                overview={overview}
                onOpen={onOpen}
              />
            ))}
        </GroupedSection>
      ) : null}

      {count > limit + (selected === "sent" ? recent.sent.length : 0) ? (
        <Button
          compact
          label={m(msg("Show more"))}
          onPress={() => setLimit((current) => current + 50)}
        />
      ) : null}
    </View>
  );
}

function ScheduledRow(props: {
  readonly entry: PingStateEntry<"scheduled">;
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly onOpen: (conversationKey: string, thread?: string) => void;
}) {
  const { entry, environmentId, overview, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const { save } = useNitroPingLaterActions(environmentId);
  const { id, updatedAt } = entry;
  const message = entry.value!;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(message.content);
  const [sendAt, setSendAt] = useState(message.sendAt);
  const sent = message.state === "sent";
  const sending = message.state === "pending" && Boolean(message.eventId);

  const change = (value: PingScheduledMessage | null) =>
    save({ doc: "scheduled", changes: [{ id, value, expectedUpdatedAt: updatedAt }] });
  const hold = () => change({ ...message, holdUntil: Date.now() + 120_000 });
  const renew = useEffectEvent(() => {
    void hold();
  });
  const holding = editing && message.state === "pending";

  useEffect(() => {
    if (!holding) return;
    const timer = setInterval(renew, 60_000);
    return () => clearInterval(timer);
  }, [holding]);

  const reschedule = (nextSendAt: number, content: string) => {
    const { mentions, groupMention, ...body } = editableMessage(message);
    const picked = overview.people.filter((person) => mentions?.includes(person.pubkey));
    const unchanged = content === message.content;
    const remaining = unchanged
      ? mentions
      : draftMentions(content, overview, picked).filter((key) => mentions?.includes(key));
    const keepGroup =
      groupMention &&
      (unchanged ||
        pingGroupMentionsIn(content, [{ kind: "everyone", handle: groupMention, count: 0 }], picked)
          .length > 0);
    void change({
      ...body,
      state: "pending",
      content,
      sendAt: nextSendAt,
      ...(remaining ? { mentions: remaining } : {}),
      ...(keepGroup ? { groupMention } : {}),
    }).then((ok) => {
      if (ok) setEditing(false);
    });
  };

  const label = destinationTitle(
    `g:${message.groupId}`,
    overview,
    m(msg("Confidential message")),
    m(msg("Conversation")),
  );

  return (
    <View layout={{ padding: 12, gap: 6 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable
          onPress={() => onOpen(`g:${message.groupId}`, message.rootId)}
          layout={{ flex: 1 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.primary} numberOfLines={1}>
            {`${label}${message.rootId ? ` · ${m(msg("Thread"))}` : ""}`}
          </Text>
        </Pressable>
        <Text fontSize={12} color={theme.muted}>
          {`${sent && updatedAt - message.sendAt >= 60_000 ? `${m(msg("Sent late"))} · ` : ""}${new Date(
            sent ? updatedAt : message.sendAt,
          ).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}`}
        </Text>
      </View>

      {editing ? (
        <View layout={{ gap: 8 }}>
          {holding ? (
            <Text fontSize={12} color={theme.muted} numberOfLines={0}>
              {m(
                msg(
                  "Sending is paused while you edit. If you leave, the saved message resumes within two minutes.",
                ),
              )}
            </Text>
          ) : null}
          <TextInput
            multiline
            defaultValue={text}
            placeholder={m(msg("Message"))}
            onTextChanged={(ev) => setText(ev.text)}
            layout={{ minHeight: 40 }}
          />
          <Button
            compact
            label={m(
              msg`Send at ${{
                time: new Date(sendAt).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                }),
              }}`,
            )}
            onPress={async () => {
              const iso = await pickDate({
                title: m(msg("Send at")),
                confirmText: m(msg("Choose")),
                initial: new Date(Math.max(sendAt, Date.now() + 60_000)),
                minimum: new Date(Date.now() + 60_000),
              });
              if (!iso) return;
              const parsed = Date.parse(iso);
              if (parsed > Date.now()) setSendAt(parsed);
              else showBriefToast(m(msg("Choose a future time.")));
            }}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Button
              compact
              tone="primary"
              label={m(msg("Save changes"))}
              disabled={!text.trim() && message.attachments.length === 0}
              onPress={() => {
                if (sendAt <= Date.now()) {
                  showBriefToast(m(msg("Choose a future time.")));
                  return;
                }
                reschedule(sendAt, text.trim());
              }}
            />
            <Button
              compact
              label={holding ? m(msg("Discard edits and resume")) : m(msg("Discard edits"))}
              onPress={() => {
                if (holding) {
                  reschedule(message.sendAt, message.content);
                  return;
                }
                setEditing(false);
                setText(message.content);
                setSendAt(message.sendAt);
              }}
            />
            <Button
              compact
              label={m(msg("Cancel message"))}
              onPress={() => void change(null)}
            />
          </View>
        </View>
      ) : (
        <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
          {message.content}
        </Text>
      )}

      {message.attachments.length > 0 ? (
        <Text fontSize={12} color={theme.muted} numberOfLines={1}>
          {`📎 ${message.attachments.map((file) => file.name).join(", ")}`}
        </Text>
      ) : null}

      {message.state === "failed" ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {message.error ?? m(msg("No room to send."))}
        </Text>
      ) : null}

      {message.retryAt ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text fontSize={13} color={theme.muted}>
            {m(msg`Retrying at ${{ time: new Date(message.retryAt).toLocaleTimeString() }}`)}
          </Text>
          {message.hostKey === overview.me ? (
            <Button
              compact
              label={m(msg("Cancel message"))}
              onPress={() => void change(null)}
            />
          ) : null}
        </View>
      ) : sending ? (
        <Text fontSize={13} color={theme.muted}>
          {m(msg("Sending…"))}
        </Text>
      ) : null}

      {!editing && (sent || message.hostKey !== overview.me) ? (
        <View layout={{ gap: 6 }}>
          {!sent ? (
            <Text fontSize={12} color={theme.muted} numberOfLines={0}>
              {m(
                msg(
                  "Scheduled on another computer. You can remove it if that computer is no longer linked.",
                ),
              )}
            </Text>
          ) : null}
          <View layout={{ flexDirection: "row" }}>
            <Button compact label={m(msg("Remove"))} onPress={() => void change(null)} />
          </View>
        </View>
      ) : !editing && !sending ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button
            compact
            label={m(msg("Edit"))}
            onPress={() => {
              const openEditor = () => {
                setText(message.content);
                setSendAt(message.sendAt);
                setEditing(true);
              };
              if (message.state === "failed") openEditor();
              else
                void hold().then((ok) => {
                  if (ok) openEditor();
                });
            }}
          />
          <Button
            compact
            label={m(msg("Send now"))}
            onPress={() => reschedule(Date.now(), message.content)}
          />
          <Button
            compact
            label={m(msg("Cancel message"))}
            onPress={() => void change(null)}
          />
        </View>
      ) : null}
    </View>
  );
}
