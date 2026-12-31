import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useAtomValue } from "@effect/atom-react";
import { groupPingBookmarks } from "@t3tools/client-runtime/state/ping-files";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingBookmark,
  PingBookmarkAction,
  PingBookmarkFolder,
} from "@t3tools/contracts/pingFiles";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay } from "./messagingState";
import { useRefreshTab } from "./PingFiles";

type Editor = {
  folder: boolean;
  id?: string;
  name: string;
  emoji: string;
  url: string;
  folderId: string | null;
};
const empty = { name: "", emoji: "", url: "", folderId: null };

export function PingBookmarks({
  environmentId,
  groupId,
  version,
  editable,
}: {
  environmentId: EnvironmentId;
  groupId: string;
  version: number | undefined;
  editable: boolean;
}) {
  const gt = useGT();
  const list = useEnvironmentQuery(relay.pingBookmarksList({ environmentId, input: { groupId } }));
  useRefreshTab(version, list.refresh);
  const allowed = useAtomValue(relay.pingBookmarkAction.permissionAtom(environmentId)) && editable;
  const act = useAtomCommand(relay.pingBookmarkAction, { reportFailure: false });
  const [editor, edit] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (input: PingBookmarkAction) => {
    setBusy(true);
    const result = await act({ environmentId, input });
    setBusy(false);
    setFailure(chatFailure(result, gt`Couldn't save the bookmark.`));
    if (result._tag === "Success") edit(null);
  };
  if (list.error)
    return (
      <>
        <Text>{list.error}</Text>
        <Button label={gt`Retry`} onPress={list.refresh} />
      </>
    );
  if (!list.data) return <ActivityIndicator />;
  const grouped = groupPingBookmarks(list.data.bookmarks, list.data.folders);
  const items: (PingBookmark | PingBookmarkFolder)[] = [
    ...grouped.ungrouped,
    ...grouped.folders.flatMap(({ folder, bookmarks }) => [folder, ...bookmarks]),
  ];
  const notice = failure ? (
    <Notice
      tone="danger"
      message={failure}
      onDismiss={() => setFailure(null)}
      dismissLabel={gt`Dismiss`}
    />
  ) : null;
  if (allowed && editor) {
    const heading = editor.folder ? gt`Folder name` : gt`Bookmark title`;
    const save = () => {
      const base = { groupId, emoji: editor.emoji.trim(), ...(editor.id ? { id: editor.id } : {}) };
      void run(
        editor.folder
          ? { ...base, _tag: "upsertFolder", name: editor.name.trim() }
          : {
              ...base,
              _tag: "upsertBookmark",
              title: editor.name.trim(),
              url: editor.url.trim(),
              folderId: editor.folderId,
            },
      );
    };
    return (
      <LegendList
        estimatedItemSize={88}
        renderScrollComponent={NativeScrollView}
        extraData={{ editor, busy }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16 }}
        data={editor.folder ? [] : list.data.folders}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <View className="gap-3 py-3">
            {notice}
            <AppTextInput
              className="min-h-10 rounded-xl bg-subtle px-3 text-foreground"
              accessibilityLabel={heading}
              placeholder={heading}
              maxLength={editor.folder ? 80 : 120}
              value={editor.name}
              onChangeText={(name) => edit({ ...editor, name })}
            />
            <AppTextInput
              className="min-h-10 rounded-xl bg-subtle px-3 text-foreground"
              accessibilityLabel={gt`Emoji`}
              placeholder={gt`Emoji (optional)`}
              maxLength={16}
              value={editor.emoji}
              onChangeText={(emoji) => edit({ ...editor, emoji })}
            />
            {!editor.folder ? (
              <AppTextInput
                className="min-h-10 rounded-xl bg-subtle px-3 text-foreground"
                accessibilityLabel={gt`Web address`}
                placeholder={gt`Web address`}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                maxLength={2048}
                value={editor.url}
                onChangeText={(url) => edit({ ...editor, url })}
              />
            ) : null}
            <View className="flex-row gap-2">
              <Button
                label={gt`Save`}
                tone="primary"
                size="compact"
                loading={busy}
                disabled={!editor.name.trim() || (!editor.folder && !editor.url.trim())}
                onPress={save}
              />
              <Button
                label={gt`Cancel`}
                size="compact"
                disabled={busy}
                onPress={() => edit(null)}
              />
            </View>
            {!editor.folder ? (
              <Button
                label={gt`No folder`}
                size="compact"
                tone={editor.folderId === null ? "secondary" : "text"}
                onPress={() => edit({ ...editor, folderId: null })}
              />
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <Button
            size="compact"
            label={item.name}
            tone={item.id === editor.folderId ? "secondary" : "text"}
            onPress={() => edit({ ...editor, folderId: item.id })}
          />
        )}
      />
    );
  }
  return (
    <LegendList
      estimatedItemSize={88}
      renderScrollComponent={NativeScrollView}
      extraData={{ busy, allowed }}
      contentContainerStyle={{ paddingHorizontal: 16 }}
      data={items}
      keyExtractor={(item) => item.id}
      ListHeaderComponent={
        <>
          {notice}
          {allowed ? (
            <View className="flex-row flex-wrap gap-2 py-3">
              <Button
                label={gt`Add bookmark`}
                size="compact"
                onPress={() => edit({ ...empty, folder: false })}
              />
              <Button
                label={gt`Add folder`}
                size="compact"
                onPress={() => edit({ ...empty, folder: true })}
              />
            </View>
          ) : null}
        </>
      }
      ListEmptyComponent={<Text className="py-5">{gt`No bookmarks yet.`}</Text>}
      renderItem={({ item }) => {
        const bookmark = "url" in item ? item : null;
        const name = "name" in item ? item.name : item.title;
        const label = [item.emoji, name].filter(Boolean).join(" ");
        return (
          <View className="gap-1 border-b border-border-subtle py-3">
            {bookmark ? (
              <Pressable accessibilityRole="link" onPress={() => void tryOpenWebLink(bookmark.url)}>
                <Text className="font-t3-medium text-primary-text">{label}</Text>
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {bookmark.url}
                </Text>
              </Pressable>
            ) : (
              <Text className="font-t3-bold">{label}</Text>
            )}
            {allowed ? (
              <View className="flex-row">
                <Button
                  tone="text"
                  size="compact"
                  label={gt`Edit`}
                  disabled={busy}
                  onPress={() =>
                    edit({
                      folder: !bookmark,
                      name,
                      id: item.id,
                      emoji: item.emoji ?? "",
                      folderId: bookmark?.folderId ?? null,
                      url: bookmark?.url ?? "",
                    })
                  }
                />
                <Button
                  tone="text"
                  size="compact"
                  label={gt`Remove`}
                  disabled={busy}
                  onPress={() =>
                    void run({
                      _tag: bookmark ? "removeBookmark" : "removeFolder",
                      groupId,
                      id: item.id,
                    })
                  }
                />
              </View>
            ) : null}
          </View>
        );
      }}
    />
  );
}
