import { useAtomValue } from "@effect/atom-react";
import { groupPingBookmarks, parseSafeHttpUrl } from "@t3tools/client-runtime/state/ping-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingBookmark,
  PingBookmarkAction,
  PingBookmarkFolder,
} from "@t3tools/contracts/pingFiles";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

type BookmarkEditor =
  | { readonly _tag: "bookmark"; readonly existing?: PingBookmark; readonly folderId?: string }
  | { readonly _tag: "folder"; readonly existing?: PingBookmarkFolder };

/**
 * Channel bookmarks bar for Nitro conversations (flag `files`).
 * Renders ungrouped bookmark chips, folder menus, and inline add/edit forms when `canEdit`.
 */
export function PingBookmarksStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly canEdit: boolean;
}) {
  const { environmentId, groupId, canEdit } = props;
  const m = useMessages();
  const theme = useTheme();
  const queryAtom = teamRelayEnvironment.pingBookmarksList({
    environmentId,
    input: { groupId },
  });
  const queryResult = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(queryResult, () => null);
  const [editor, setEditor] = useState<BookmarkEditor | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (queryResult._tag === "Failure" && data === null) {
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 6,
          gap: 8,
        }}
        style={{ background: theme.groupedCard }}
      >
        <Text fontSize={12} color={theme.danger} numberOfLines={2} layout={{ flex: 1 }}>
          {formatQueryError(queryResult.cause, m)}
        </Text>
        <Button
          compact
          label={m(msg("Try again"))}
          onPress={() => appAtomRegistry.refresh(queryAtom)}
        />
      </View>
    );
  }

  const bookmarks = data?.bookmarks ?? [];
  const folders = data?.folders ?? [];
  const grouped = groupPingBookmarks(bookmarks, folders);
  const hasAny = bookmarks.length > 0 || folders.length > 0;
  if (!hasAny && !canEdit && editor === null) return null;

  const submit = async (action: PingBookmarkAction): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingBookmarkAction,
      { environmentId, input: action },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success") return true;
    const reason =
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not save bookmark."));
    setActionError(reason);
    showBriefToast(reason);
    return false;
  };

  return (
    <View
      layout={{ gap: 8, paddingHorizontal: 16, paddingVertical: 6 }}
      style={{ background: theme.groupedCard }}
    >
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {grouped.ungrouped.map((bookmark) => (
          <ContextMenu
            key={bookmark.id}
            items={
              canEdit
                ? [
                    { id: "open", title: m(msg("Open link")) },
                    { id: "edit", title: m(msg("Edit")) },
                    { id: "remove", title: m(msg("Remove")), destructive: true },
                  ]
                : [{ id: "open", title: m(msg("Open link")) }]
            }
            onSelect={(id) => {
              if (id === "open") {
                const safe = parseSafeHttpUrl(bookmark.url);
                if (safe) openUrl(safe.href);
              } else if (id === "edit") {
                setActionError(null);
                setEditor({ _tag: "bookmark", existing: bookmark });
              } else if (id === "remove") {
                void submit({ _tag: "removeBookmark", groupId, id: bookmark.id });
              }
            }}
          >
            <Pressable
              onPress={() => {
                const safe = parseSafeHttpUrl(bookmark.url);
                if (safe) openUrl(safe.href);
              }}
              layout={{ paddingHorizontal: 10, paddingVertical: 5 }}
              style={{ background: theme.subtle, cornerRadius: 12 }}
            >
              <Text fontSize={13} color={theme.foreground} numberOfLines={1}>
                {`${bookmark.emoji ? `${bookmark.emoji} ` : "🔗 "}${bookmark.title}`}
              </Text>
            </Pressable>
          </ContextMenu>
        ))}

        {grouped.folders.map(({ folder, bookmarks: items }) => {
          const menuItems = [
            ...items.map((bookmark) => ({
              id: `open:${bookmark.id}`,
              title: `${bookmark.emoji ? `${bookmark.emoji} ` : ""}${bookmark.title}`,
              group: m(msg("Bookmarks")),
              on: false,
            })),
            ...(canEdit
              ? [
                  ...items.map((bookmark) => ({
                    id: `edit:${bookmark.id}`,
                    title: m(msg`Edit ${{ title: bookmark.title }}`),
                    group: m(msg("Edit")),
                    on: false,
                  })),
                  ...items.map((bookmark) => ({
                    id: `del:${bookmark.id}`,
                    title: m(msg`Remove ${{ title: bookmark.title }}`),
                    group: m(msg("Edit")),
                    on: false,
                  })),
                  {
                    id: "folder:add",
                    title: m(msg("Add bookmark to folder")),
                    group: m(msg("Folder")),
                    on: false,
                  },
                  {
                    id: "folder:edit",
                    title: m(msg("Edit folder")),
                    group: m(msg("Folder")),
                    on: false,
                  },
                  {
                    id: "folder:remove",
                    title: m(msg("Remove folder")),
                    group: m(msg("Folder")),
                    on: false,
                  },
                ]
              : []),
          ];
          return (
            <View
              key={folder.id}
              layout={{ paddingHorizontal: 10, paddingVertical: 5 }}
              style={{ background: theme.subtle, cornerRadius: 12 }}
            >
              <Text fontSize={13} color={theme.foreground} numberOfLines={1}>
                {`${folder.emoji ? `${folder.emoji} ` : "📁 "}${folder.name} (${items.length}) ▾`}
              </Text>
              <MenuOverlay
                accessibilityTitle={folder.name}
                items={menuItems}
                onSelect={(id) => {
                  if (id.startsWith("open:")) {
                    const target = items.find((b) => b.id === id.slice(5));
                    const safe = target ? parseSafeHttpUrl(target.url) : null;
                    if (safe) openUrl(safe.href);
                  } else if (id.startsWith("edit:")) {
                    const target = items.find((b) => b.id === id.slice(5));
                    if (target) {
                      setActionError(null);
                      setEditor({ _tag: "bookmark", existing: target });
                    }
                  } else if (id.startsWith("del:")) {
                    void submit({ _tag: "removeBookmark", groupId, id: id.slice(4) });
                  } else if (id === "folder:add") {
                    setActionError(null);
                    setEditor({ _tag: "bookmark", folderId: folder.id });
                  } else if (id === "folder:edit") {
                    setActionError(null);
                    setEditor({ _tag: "folder", existing: folder });
                  } else if (id === "folder:remove") {
                    void submit({ _tag: "removeFolder", groupId, id: folder.id });
                  }
                }}
              />
            </View>
          );
        })}

        {canEdit ? (
          <View
            layout={{ paddingHorizontal: 10, paddingVertical: 5 }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <Text fontSize={13} color={theme.primary}>
              {hasAny ? `+ ${m(msg("Add"))}` : `+ ${m(msg("Add a bookmark"))}`}
            </Text>
            <MenuOverlay
              accessibilityTitle={m(msg("Add a bookmark"))}
              items={[
                { id: "bookmark", title: m(msg("Add a bookmark")), group: "", on: false },
                { id: "folder", title: m(msg("Create a folder")), group: "", on: false },
              ]}
              onSelect={(id) => {
                setActionError(null);
                setEditor(id === "folder" ? { _tag: "folder" } : { _tag: "bookmark" });
              }}
            />
          </View>
        ) : null}
      </View>

      {editor?._tag === "bookmark" ? (
        <BookmarkInlineEditor
          key={editor.existing?.id ?? `new-bookmark-${editor.folderId ?? ""}`}
          folders={folders}
          existing={editor.existing}
          initialFolderId={editor.folderId}
          busy={busy}
          error={actionError}
          onClose={() => setEditor(null)}
          onSave={async (values) => {
            const ok = await submit({
              _tag: "upsertBookmark",
              groupId,
              ...(editor.existing ? { id: editor.existing.id } : {}),
              url: values.url,
              title: values.title,
              emoji: values.emoji,
              folderId: values.folderId || null,
            });
            if (ok) setEditor(null);
          }}
        />
      ) : null}

      {editor?._tag === "folder" ? (
        <FolderInlineEditor
          key={editor.existing?.id ?? "new-folder"}
          existing={editor.existing}
          busy={busy}
          error={actionError}
          onClose={() => setEditor(null)}
          onSave={async (values) => {
            const ok = await submit({
              _tag: "upsertFolder",
              groupId,
              ...(editor.existing ? { id: editor.existing.id } : {}),
              name: values.name,
              emoji: values.emoji,
            });
            if (ok) setEditor(null);
          }}
        />
      ) : null}
    </View>
  );
}

function BookmarkInlineEditor(props: {
  readonly folders: ReadonlyArray<PingBookmarkFolder>;
  readonly existing?: PingBookmark | undefined;
  readonly initialFolderId?: string | undefined;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (values: {
    readonly url: string;
    readonly title: string;
    readonly emoji: string;
    readonly folderId: string;
  }) => Promise<void>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [url, setUrl] = useState(props.existing?.url ?? "");
  const [title, setTitle] = useState(props.existing?.title ?? "");
  const [emoji, setEmoji] = useState(props.existing?.emoji ?? "");
  const [folderId, setFolderId] = useState(props.existing?.folderId ?? props.initialFolderId ?? "");
  const [validation, setValidation] = useState<string | null>(null);

  const selectedFolder = props.folders.find((f) => f.id === folderId);
  const save = async () => {
    const parsed = parseSafeHttpUrl(url);
    if (!parsed) {
      setValidation(m(msg("Enter a valid http:// or https:// link.")));
      return;
    }
    if (title.trim() === "") {
      setValidation(m(msg("Enter a title for this bookmark.")));
      return;
    }
    setValidation(null);
    await props.onSave({ url: parsed.href, title: title.trim(), emoji: emoji.trim(), folderId });
  };

  return (
    <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.screen, cornerRadius: 12 }}>
      <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
        {props.existing ? m(msg("Edit bookmark")) : m(msg("Add a bookmark"))}
      </Text>
      <TextInput
        defaultValue={url}
        placeholder="https://…"
        onTextChanged={(change) => setUrl(change.text)}
        layout={{ minHeight: 36 }}
      />
      <TextInput
        defaultValue={title}
        placeholder={m(msg("Title"))}
        onTextChanged={(change) => setTitle(change.text)}
        layout={{ minHeight: 36 }}
      />
      <TextInput
        defaultValue={emoji}
        placeholder={m(msg("Emoji (optional)"))}
        onTextChanged={(change) => setEmoji(change.text)}
        layout={{ minHeight: 36 }}
      />
      {props.folders.length > 0 ? (
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          <Text fontSize={13} color={theme.foreground}>
            {selectedFolder
              ? `${m(msg("Folder"))}: ${selectedFolder.emoji ? `${selectedFolder.emoji} ` : ""}${selectedFolder.name}`
              : `${m(msg("Folder"))}: ${m(msg("No folder"))}`}
          </Text>
          <MenuOverlay
            accessibilityTitle={m(msg("Folder"))}
            items={[
              { id: "", title: m(msg("No folder")), group: "", on: folderId === "" },
              ...props.folders.map((folder) => ({
                id: folder.id,
                title: folder.emoji ? `${folder.emoji} ${folder.name}` : folder.name,
                group: "",
                on: folderId === folder.id,
              })),
            ]}
            onSelect={setFolderId}
          />
        </View>
      ) : null}
      {validation !== null || props.error !== null ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {validation ?? props.error ?? ""}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button compact label={m(msg("Cancel"))} disabled={props.busy} onPress={props.onClose} />
        <Button
          compact
          tone="primary"
          label={props.existing ? m(msg("Save")) : m(msg("Add"))}
          disabled={props.busy}
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}

function FolderInlineEditor(props: {
  readonly existing?: PingBookmarkFolder | undefined;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (values: { readonly name: string; readonly emoji: string }) => Promise<void>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [name, setName] = useState(props.existing?.name ?? "");
  const [emoji, setEmoji] = useState(props.existing?.emoji ?? "");
  const [validation, setValidation] = useState<string | null>(null);

  const save = async () => {
    if (name.trim() === "") {
      setValidation(m(msg("Enter a folder name.")));
      return;
    }
    setValidation(null);
    await props.onSave({ name: name.trim(), emoji: emoji.trim() });
  };

  return (
    <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.screen, cornerRadius: 12 }}>
      <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
        {props.existing ? m(msg("Edit folder")) : m(msg("Create a folder"))}
      </Text>
      <TextInput
        defaultValue={name}
        placeholder={m(msg("Folder name"))}
        onTextChanged={(change) => setName(change.text)}
        layout={{ minHeight: 36 }}
      />
      <TextInput
        defaultValue={emoji}
        placeholder={m(msg("Emoji (optional)"))}
        onTextChanged={(change) => setEmoji(change.text)}
        layout={{ minHeight: 36 }}
      />
      {validation !== null || props.error !== null ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {validation ?? props.error ?? ""}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button compact label={m(msg("Cancel"))} disabled={props.busy} onPress={props.onClose} />
        <Button
          compact
          tone="primary"
          label={props.existing ? m(msg("Save")) : m(msg("Create"))}
          disabled={props.busy}
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}
