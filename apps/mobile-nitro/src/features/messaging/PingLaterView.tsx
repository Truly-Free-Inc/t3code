import { useAtomValue } from "@effect/atom-react";
import { setReminder } from "@t3tools/client-runtime/state/ping-later";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingLaterItem } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import { dueLaterReminders } from "./pingLaterDrafts.logic.ts";
import { pickPingDateTime, useNitroPingLaterActions } from "./pingLaterSync.ts";
import { randomUUID } from "../../platform/native.ts";

type LaterTab = "in_progress" | "done" | "archived";

function conversationLabel(conversationKey: string, overview: TeamRelayChatOverview): string {
  if (conversationKey.startsWith("c:")) return "";
  const groupId = conversationKey.slice(2);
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
 * Synced Ping Later view (saved messages, personal to-dos, and reminders).
 * Mounted only while `pingFeatures.later` is on.
 */
export function PingLaterView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly onOpen: (conversationKey: string) => void;
}) {
  const { environmentId, overview, onOpen } = props;
  const m = useMessages();
  const theme = useTheme();
  const { allowed, save } = useNitroPingLaterActions(environmentId);
  const entries = useAtomValue(teamRelayEnvironment.pingDocument(environmentId, "later"));
  const now = useSecondClock(true, (ms) => Math.floor(ms / 30_000) * 30_000);
  const [tab, setTab] = useState<LaterTab>("in_progress");
  const [text, setText] = useState("");
  const [inputKey, setInputKey] = useState(0);
  const [limit, setLimit] = useState(50);

  if (!allowed) {
    return (
      <ListMessage
        icon="bookmark"
        title={m(msg("You don't have access to this view."))}
        detail={m(msg("Saved messages, reminders, and personal to-dos."))}
      />
    );
  }

  const items = Object.values(entries ?? {})
    .filter((entry) => entry.value?.state === tab)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const due = dueLaterReminders(entries, now);

  const change = (id: string, value: PingLaterItem | null) =>
    save({
      doc: "later",
      changes: [{ id, value, expectedUpdatedAt: entries?.[id]?.updatedAt ?? null }],
    });

  const addTodo = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const ok = await change(randomUUID(), {
      text: trimmed,
      createdAt: Date.now(),
      state: "in_progress",
    });
    if (ok) {
      setText("");
      setInputKey((key) => key + 1);
      setTab("in_progress");
    }
  };

  const setItemReminder = async (id: string, value: PingLaterItem) => {
    const at = await pickPingDateTime({
      title: m(msg("Remind me")),
      confirmTitle: m(msg("Set reminder")),
      m,
    });
    if (at !== null) void change(id, setReminder(value, at));
  };

  return (
    <View layout={{ gap: 12 }}>
      <SegmentedControl
        compact
        options={[
          { value: "in_progress" as const, label: m(msg("In progress")) },
          { value: "done" as const, label: m(msg("Done")) },
          { value: "archived" as const, label: m(msg("Archived")) },
        ]}
        selected={tab}
        onSelect={(next) => {
          setTab(next);
          setLimit(50);
        }}
      />

      {due.length > 0 && tab === "in_progress" ? (
        <View
          layout={{ padding: 10, gap: 4 }}
          style={{ background: theme.warningBackground, cornerRadius: 12 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.warningForeground}>
            {m(msg`${{ count: due.length }} due reminders`)}
          </Text>
          <Text fontSize={12} color={theme.warningForeground} numberOfLines={2}>
            {due
              .slice(0, 3)
              .map(({ item }) => item.text || m(msg("Saved message")))
              .join(" · ")}
          </Text>
        </View>
      ) : null}

      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TextInput
          key={inputKey}
          defaultValue={text}
          placeholder={m(msg("Add a personal to-do"))}
          onTextChanged={(ev) => setText(ev.text)}
          layout={{ flex: 1, minHeight: 38 }}
        />
        <Button
          compact
          tone="primary"
          label={m(msg("Add"))}
          disabled={!text.trim()}
          onPress={() => void addTodo()}
        />
      </View>

      {!entries ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : items.length === 0 ? (
        <ListMessage
          icon="bookmark"
          title={m(msg("No items here yet."))}
          detail={m(msg("Save messages or add a personal to-do to keep track of them here."))}
        />
      ) : (
        <GroupedSection>
          {items.slice(0, limit).map(({ id, value }) => {
            if (!value) return null;
            const isConfidential = value.conversationKey?.startsWith("c:") === true;
            const destLabel = value.conversationKey
              ? isConfidential
                ? m(msg("Confidential message"))
                : conversationLabel(value.conversationKey, overview) || m(msg("Conversation"))
              : m(msg("Personal to-do"));
            const isDue =
              tab === "in_progress" && value.remindAt !== undefined && value.remindAt <= now;

            return (
              <ContextMenu
                key={id}
                items={[
                  ...(tab === "in_progress" && !isConfidential
                    ? [{ id: "remind", title: m(msg("Remind me")) }]
                    : []),
                  ...(value.remindAt !== undefined
                    ? [{ id: "clear-reminder", title: m(msg("Remove reminder")) }]
                    : []),
                  {
                    id: "toggle-done",
                    title: tab === "in_progress" ? m(msg("Mark done")) : m(msg("Reopen")),
                  },
                  ...(tab !== "archived"
                    ? [{ id: "archive", title: m(msg("Archive")) }]
                    : []),
                  { id: "remove", title: m(msg("Remove")), destructive: true },
                ]}
                onSelect={(actionId) => {
                  if (actionId === "remind") void setItemReminder(id, value);
                  else if (actionId === "clear-reminder")
                    void change(id, setReminder(value, null));
                  else if (actionId === "toggle-done") {
                    void change(id, {
                      ...value,
                      state: tab === "in_progress" ? "done" : "in_progress",
                    });
                  } else if (actionId === "archive") {
                    void change(id, { ...value, state: "archived" });
                  } else if (actionId === "remove") {
                    void change(id, null);
                  }
                }}
              >
                <Pressable
                  onPress={() => {
                    if (value.conversationKey) onOpen(value.conversationKey);
                  }}
                  layout={{ padding: 12, gap: 6 }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text
                      fontSize={13}
                      fontWeight="semibold"
                      color={theme.primary}
                      numberOfLines={1}
                      layout={{ flex: 1 }}
                    >
                      {destLabel}
                    </Text>
                    {value.remindAt !== undefined ? (
                      <Text
                        fontSize={12}
                        color={isDue ? theme.warningForeground : theme.muted}
                        numberOfLines={1}
                      >
                        {`${isDue ? "⏰ " : ""}${new Date(value.remindAt).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}`}
                      </Text>
                    ) : null}
                  </View>
                  {value.text && !isConfidential ? (
                    <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                      {value.text}
                    </Text>
                  ) : null}
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {tab === "in_progress" && !isConfidential ? (
                      <Button
                        compact
                        label={value.remindAt ? m(msg("Change reminder")) : m(msg("Remind me"))}
                        onPress={() => void setItemReminder(id, value)}
                      />
                    ) : null}
                    <Button
                      compact
                      label={tab === "in_progress" ? m(msg("Mark done")) : m(msg("Reopen"))}
                      onPress={() =>
                        void change(id, {
                          ...value,
                          state: tab === "in_progress" ? "done" : "in_progress",
                        })
                      }
                    />
                  </View>
                </Pressable>
              </ContextMenu>
            );
          })}
        </GroupedSection>
      )}

      {items.length > limit ? (
        <Button
          compact
          label={m(msg("Show more"))}
          onPress={() => setLimit((current) => current + 50)}
        />
      ) : null}
    </View>
  );
}
