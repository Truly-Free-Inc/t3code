import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  filterNotifications,
  needsAction,
  reviewTarget,
  type Notice,
  type NoticeAction,
} from "@t3tools/client-runtime/state/notifications";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View, ScrollView } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { inbox } from "../../state/notifications";
import { appAtomRegistry } from "../../state/atom-registry";

import { openSettings } from "./settings-navigation";

export function NotificationInbox() {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const navigation = useNavigation();
  const { rows, count, loading, failed } = useAtomValue(inbox.feed);
  const [action, setAction] = useState(true);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [limit, setLimit] = useState(20);
  const visible = filterNotifications(rows, action, query, category);
  const update = (action: NoticeAction, items: readonly Notice[]) =>
    void inbox.act(appAtomRegistry, action, items);
  const open = (row: Notice) => {
    update("read", [row]);
    const { threadId, environmentId, target, kind } = row;
    const pr = reviewTarget(row);
    if (threadId && !pr) selectDetail({ name: "Thread", params: { threadId, environmentId } });
    else if (pr) selectDetail({ name: "PullRequest", params: { environmentId, ...pr } });
    else if (target && (kind === "Ping" || kind === "Huddle"))
      navigation.navigate("MessagingConversation", { environmentId, conversationKey: target });
    else
      openSettings(
        navigation,
        kind === "Update" ? "SettingsProviderAccounts" : "SettingsScheduledTasks",
      );
  };
  return (
    <View className="gap-2 pb-4">
      <View className="flex-row gap-2">
        <Button
          size="compact"
          tone={action ? "primary" : "secondary"}
          label={gt`Needs action` + " · " + count}
          onPress={() => setAction(true)}
        />
        <Button
          size="compact"
          tone={action ? "secondary" : "primary"}
          label={gt`All`}
          onPress={() => setAction(false)}
        />
      </View>
      <TextInput
        accessibilityLabel={gt`Search notifications`}
        placeholder={gt`Search notifications`}
        value={query}
        onChangeText={setQuery}
        className="rounded-xl bg-surface p-3 text-foreground"
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {["", ...new Set(rows.map((row) => row.kind))].map((kind) => (
          <Button
            key={kind}
            size="compact"
            tone={category === kind ? "secondary" : "text"}
            label={kind || gt`All categories`}
            onPress={() => setCategory(kind)}
          />
        ))}
      </ScrollView>
      <View className="flex-row flex-wrap">
        <Button
          tone="text"
          size="compact"
          label={gt`Mark all read`}
          onPress={() => update("read", rows)}
        />
        <Button
          tone="text"
          size="compact"
          label={gt`Clear read`}
          onPress={() =>
            update(
              "clear",
              rows.filter((row) => !needsAction(row)),
            )
          }
        />
      </View>
      {failed && <Text>{gt`Couldn’t load some notifications.`}</Text>}
      {!visible.length && <Text>{loading ? gt`Loading…` : gt`No matching notifications`}</Text>}
      {visible.slice(0, limit).map((row) => (
        <View className="gap-1 rounded-xl bg-surface p-3" key={row.environmentId + ":" + row.id}>
          <Pressable accessibilityRole="button" onPress={() => open(row)}>
            <Text className="text-xs text-foreground-muted">
              {row.kind} · {row.pending ? gt`Pending` : row.read ? gt`Read` : gt`Unread`} ·{" "}
              {new Date(row.at).toLocaleString()}
            </Text>
            <Text className="font-semibold">{row.title}</Text>
            {row.project && <Text>{row.project}</Text>}
          </Pressable>
          <View className="flex-row">
            {!row.read && (
              <Button
                tone="text"
                size="compact"
                label={gt`Mark read`}
                onPress={() => update("read", [row])}
              />
            )}
            <Button
              tone="text"
              size="compact"
              label={gt`Dismiss`}
              onPress={() => update("dismiss", [row])}
            />
          </View>
        </View>
      ))}
      {visible.length > limit && (
        <Button label={gt`Load older`} onPress={() => setLimit(limit + 20)} />
      )}
    </View>
  );
}
