import { useAtomValue } from "@effect/atom-react";
import {
  createNotifications,
  filterNotifications,
  needsAction,
  reviewTarget,
  type Notice,
  type NoticeAction,
} from "@t3tools/client-runtime/state/notifications";
import { msg } from "gt-i18n";
import { useState } from "react";
import { View } from "nitro-ui-renderer";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, ChoiceMenuRow, FieldRow, Note, ToggleRow } from "./controls.tsx";
export const inbox = createNotifications(connectionAtomRuntime, connectedEnvironmentIdsAtom);
export function NotificationInbox() {
  const m = useMessages();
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
    if (threadId && !pr) openAppLink({ kind: "thread", threadId, environmentId });
    else if (pr) openAppLink({ kind: "pull-request", environmentId, ...pr });
    else if (target && (kind === "Ping" || kind === "Huddle"))
      openAppLink({ kind: "conversation", environmentId, conversationKey: target });
    else
      openAppLink({
        kind: "settings",
        screen: { name: kind === "Update" ? "Providers" : "ScheduledTasks" },
      });
  };
  return (
    <>
      <GroupedSection title={m(msg("Inbox"))}>
        <ToggleRow
          title={m(msg("Needs action")) + " · " + count}
          value={action}
          onChange={setAction}
        />
        <FieldRow
          placeholder={m(msg("Search notifications"))}
          defaultValue=""
          onChange={setQuery}
        />
        <ChoiceMenuRow
          label={m(msg("Category"))}
          options={["", ...new Set(rows.map((row) => row.kind))].map((id) => ({
            id,
            title: id || m(msg("All categories")),
          }))}
          selected={category}
          onSelect={setCategory}
        />
        <ActionRow
          icon="checkmark"
          title={m(msg("Mark all read"))}
          onPress={() => update("read", rows)}
        />
        <ActionRow
          icon="trash"
          title={m(msg("Clear read"))}
          onPress={() =>
            update(
              "clear",
              rows.filter((row) => !needsAction(row)),
            )
          }
        />
      </GroupedSection>
      {failed && <Note>{m(msg("Couldn’t load some notifications."))}</Note>}
      {!visible.length && (
        <Note>{loading ? m(msg("Loading…")) : m(msg("No matching notifications"))}</Note>
      )}
      {visible.slice(0, limit).map((row) => (
        <GroupedSection
          key={row.environmentId + ":" + row.id}
          title={row.kind + " · " + new Date(row.at).toLocaleString()}
        >
          <ActionRow
            icon={row.read ? "bell" : "bell.badge"}
            title={row.title}
            line={[
              row.project,
              row.pending ? m(msg("Pending")) : row.read ? m(msg("Read")) : m(msg("Unread")),
            ]
              .filter(Boolean)
              .join(" · ")}
            onPress={() => open(row)}
          />
          <View layout={{ flexDirection: "row" }}>
            {!row.read && (
              <Button
                tone="text"
                compact
                label={m(msg("Mark read"))}
                onPress={() => update("read", [row])}
              />
            )}
            <Button
              tone="text"
              compact
              label={m(msg("Dismiss"))}
              onPress={() => update("dismiss", [row])}
            />
          </View>
        </GroupedSection>
      ))}
      {visible.length > limit && (
        <Button label={m(msg("Load older"))} onPress={() => setLimit(limit + 20)} />
      )}
    </>
  );
}
