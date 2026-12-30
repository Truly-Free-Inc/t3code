import { setReminder } from "@t3tools/client-runtime/state/ping-later";
import {
  messagingSections,
  newClientOperationId,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { PingLaterItem } from "@t3tools/contracts/pingState";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Button } from "../../components/ui/Button";
import { PingTime } from "./PingTime";
import type { usePingMessages } from "./usePingMessages";

export type MessageViewProps = {
  messages: ReturnType<typeof usePingMessages>;
  overview: TeamRelayChatOverview;
  open: (key: string, root?: string) => void;
  source: (group: string, id: string) => void;
};
export function PingLater({ messages: { items, save }, overview, open, source }: MessageViewProps) {
  const gt = useGT();
  const [tab, select] = useState<PingLaterItem["state"]>("in_progress");
  const [text, setText] = useState("");
  const [limit, more] = useState(30);
  const [target, remind] = useState<string | null>(null);
  if (!items) return <ActivityIndicator />;
  const titles = new Map(
    messagingSections(overview).flatMap((s) => s.rows.map((r) => [r.key, r.title] as const)),
  );
  const rows = Object.values(items)
    .filter((e) => e.value?.state === tab)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const change = async (id: string, value: PingLaterItem | null) =>
    (await save({
      doc: "later",
      changes: [{ id, value, expectedUpdatedAt: items[id]?.updatedAt ?? null }],
    })) === "saved";
  const tabs = { in_progress: gt`In progress`, done: gt`Done`, archived: gt`Archived` };
  const selected = target ? items[target]?.value : null;
  return (
    <ScreenScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-3 px-4 pb-6"
    >
      <View className="flex-row flex-wrap gap-1">
        {(["in_progress", "done", "archived"] as const).map((t) => (
          <Button
            key={t}
            size="compact"
            tone={t === tab ? "primary" : "secondary"}
            label={tabs[t]}
            onPress={() => {
              select(t);
              more(30);
            }}
          />
        ))}
      </View>
      <View className="flex-row items-center gap-2">
        <AppTextInput
          className="min-h-11 flex-1 rounded-xl bg-subtle px-3 text-foreground"
          accessibilityLabel={gt`New to-do`}
          placeholder={gt`New to-do`}
          value={text}
          onChangeText={setText}
        />
        <Button
          label={gt`Add`}
          disabled={!text.trim()}
          onPress={async () => {
            if (
              await change(newClientOperationId(), {
                text: text.trim(),
                createdAt: Date.now(),
                state: "in_progress",
              })
            ) {
              setText((old) => (old === text ? "" : old));
              select("in_progress");
            }
          }}
        />
      </View>
      {!rows.length ? <Text>{gt`Nothing here yet.`}</Text> : null}
      {rows.slice(0, limit).map(({ id, value }) => {
        if (!value) return null;
        const key = value.conversationKey;
        return (
          <View key={id} className="gap-2 border-b border-border-subtle py-3">
            {key ? (
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  key.startsWith("g:") && value.eventId
                    ? source(key.slice(2), value.eventId)
                    : open(key)
                }
              >
                <Text className="font-t3-medium text-primary-text">
                  {titles.get(key) ?? gt`Open conversation`}
                </Text>
              </Pressable>
            ) : null}
            {value.text ? <Text numberOfLines={5}>{value.text}</Text> : null}
            {value.remindAt ? (
              <Text className="text-xs text-foreground-muted">
                {new Date(value.remindAt).toLocaleString()}
              </Text>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              {tab !== "in_progress" ? (
                <Button
                  label={gt`Reopen`}
                  size="compact"
                  onPress={() => void change(id, { ...value, state: "in_progress" })}
                />
              ) : (
                <Button
                  label={gt`Done`}
                  size="compact"
                  onPress={() => void change(id, { ...setReminder(value, null), state: "done" })}
                />
              )}
              {tab !== "archived" ? (
                <Button
                  label={gt`Archive`}
                  size="compact"
                  onPress={() =>
                    void change(id, { ...setReminder(value, null), state: "archived" })
                  }
                />
              ) : null}
              {!key?.startsWith("c:") ? (
                <Button label={gt`Remind me`} size="compact" onPress={() => remind(id)} />
              ) : null}
              {value.remindAt ? (
                <Button
                  label={gt`Remove reminder`}
                  size="compact"
                  onPress={() => void change(id, setReminder(value, null))}
                />
              ) : null}
              <Button
                label={gt`Remove`}
                tone="text"
                size="compact"
                onPress={() => void change(id, null)}
              />
            </View>
          </View>
        );
      })}
      {rows.length > limit ? (
        <Button label={gt`Show more`} onPress={() => more(limit + 30)} />
      ) : null}
      {target && selected ? (
        <PingTime
          reminder
          close={() => remind(null)}
          choose={(at) => change(target, setReminder(selected, at))}
        />
      ) : null}
    </ScreenScrollView>
  );
}
