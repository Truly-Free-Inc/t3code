import { useAtomValue } from "@effect/atom-react";
import {
  filterPingFiles,
  isPingFilePreviewable,
  parseSafeHttpUrl,
} from "@t3tools/client-runtime/state/ping-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import { displayName, messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingFileCategory,
  PingFileEntry,
  PingFilesListResult,
  PingLinkEntry,
  PingLinksListResult,
} from "@t3tools/contracts/pingFiles";
import type { TeamRelayAttachment, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayPersonCard } from "@t3tools/contracts/teamRelayPeople";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { PingAvatar } from "./PingAvatar.tsx";
import { formatPingFileSize } from "./pingFilesTransfer.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

export type PingConversationTab = "messages" | "files" | "pins" | "links";

/**
 * Refreshes conversation pins, files, links and bookmarks atoms whenever matching live relay
 * events arrive, even while the user is viewing another tab.
 */
export function usePingConversationLiveRefresh(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string | null;
  readonly enabled: boolean;
  readonly live: {
    readonly pingPinsVersion?: number;
    readonly pingAttachmentsVersion?: number;
    readonly pingLinksVersion?: number;
    readonly pingBookmarksVersion?: number;
  } | null;
}) {
  const { environmentId, groupId, enabled, live } = props;
  const pinsVersion = live?.pingPinsVersion ?? 0;
  const filesVersion = live?.pingAttachmentsVersion ?? 0;
  const linksVersion = live?.pingLinksVersion ?? 0;
  const bookmarksVersion = live?.pingBookmarksVersion ?? 0;
  const last = useRef({
    pins: pinsVersion,
    files: filesVersion,
    links: linksVersion,
    bookmarks: bookmarksVersion,
  });

  const refresh = useEffectEvent((kind: "pins" | "files" | "links" | "bookmarks") => {
    if (!enabled || groupId === null) return;
    if (kind === "pins") {
      appAtomRegistry.refresh(
        teamRelayEnvironment.pingPinsList({ environmentId, input: { groupId } }),
      );
    } else if (kind === "files") {
      appAtomRegistry.refresh(
        teamRelayEnvironment.pingFilesList({ environmentId, input: { groupId } }),
      );
      appAtomRegistry.refresh(teamRelayEnvironment.pingFilesList({ environmentId, input: {} }));
    } else if (kind === "links") {
      appAtomRegistry.refresh(
        teamRelayEnvironment.pingLinksList({ environmentId, input: { groupId } }),
      );
    } else {
      appAtomRegistry.refresh(
        teamRelayEnvironment.pingBookmarksList({ environmentId, input: { groupId } }),
      );
    }
  });

  useEffect(() => {
    if (pinsVersion !== last.current.pins) {
      last.current.pins = pinsVersion;
      refresh("pins");
    }
    if (filesVersion !== last.current.files) {
      last.current.files = filesVersion;
      refresh("files");
    }
    if (linksVersion !== last.current.links) {
      last.current.links = linksVersion;
      refresh("links");
    }
    if (bookmarksVersion !== last.current.bookmarks) {
      last.current.bookmarks = bookmarksVersion;
      refresh("bookmarks");
    }
  }, [pinsVersion, filesVersion, linksVersion, bookmarksVersion]);
}

/** Native segmented tab bar for a Ping conversation (Messages / Files / Pins / Links). */
export function PingConversationTabBar(props: {
  readonly active: PingConversationTab;
  readonly onChange: (tab: PingConversationTab) => void;
  readonly pinCount: number;
}) {
  const m = useMessages();
  const options: ReadonlyArray<{ readonly value: PingConversationTab; readonly label: string }> = [
    { value: "messages", label: m(msg("Messages")) },
    { value: "files", label: m(msg("Files")) },
    {
      value: "pins",
      label: props.pinCount > 0 ? `${m(msg("Pins"))} (${props.pinCount})` : m(msg("Pins")),
    },
    { value: "links", label: m(msg("Links")) },
  ];
  return (
    <View layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
      <SegmentedControl
        compact
        options={options}
        selected={props.active}
        onSelect={props.onChange}
      />
    </View>
  );
}

/** Non-Messages tab content for a Ping conversation (flag `files`). */
export function PingConversationTabPanel(props: {
  readonly activeTab: Exclude<PingConversationTab, "messages">;
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly overview: TeamRelayChatOverview;
  readonly cards: ReadonlyArray<TeamRelayPersonCard> | undefined;
  readonly canPin: boolean;
  readonly onPreview: (attachment: TeamRelayAttachment) => void;
  readonly onDownload: (attachment: TeamRelayAttachment) => void;
  readonly onShare: (attachment: TeamRelayAttachment) => void;
  readonly onJump: (messageId: string) => void;
  readonly onPinsChanged: () => void;
}) {
  if (props.activeTab === "files") {
    return (
      <ConversationFilesTab
        environmentId={props.environmentId}
        groupId={props.groupId}
        overview={props.overview}
        onPreview={props.onPreview}
        onDownload={props.onDownload}
        onShare={props.onShare}
        onJump={props.onJump}
      />
    );
  }
  if (props.activeTab === "pins") {
    return (
      <ConversationPinsTab
        environmentId={props.environmentId}
        groupId={props.groupId}
        overview={props.overview}
        cards={props.cards}
        canPin={props.canPin}
        onDownload={props.onDownload}
        onJump={props.onJump}
        onChanged={props.onPinsChanged}
      />
    );
  }
  return (
    <ConversationLinksTab
      environmentId={props.environmentId}
      groupId={props.groupId}
      overview={props.overview}
      onJump={props.onJump}
    />
  );
}

function ConversationFilesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly overview: TeamRelayChatOverview;
  readonly onPreview: (attachment: TeamRelayAttachment) => void;
  readonly onDownload: (attachment: TeamRelayAttachment) => void;
  readonly onShare: (attachment: TeamRelayAttachment) => void;
  readonly onJump: (messageId: string) => void;
}) {
  const { environmentId, groupId, overview } = props;
  const m = useMessages();
  const theme = useTheme();
  const queryAtom = teamRelayEnvironment.pingFilesList({ environmentId, input: { groupId } });
  const queryResult = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(queryResult, () => null);
  const [olderPages, setOlderPages] = useState<ReadonlyArray<PingFilesListResult>>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<PingFileCategory | "all">("all");

  const pages = data ? [data, ...olderPages] : olderPages;
  const deduped = new Map<string, PingFileEntry>();
  for (const page of pages) {
    for (const file of page.files) {
      const key = `${file.messageId}:${file.sha256}`;
      if (!deduped.has(key)) deduped.set(key, file);
    }
  }
  const countedPages = olderPages.length > 0 ? olderPages : data ? [data] : [];
  const totalScanned = countedPages.reduce((sum, page) => sum + (page.scannedMessages ?? 0), 0);
  const lastPage = pages.at(-1);
  const hasMore = lastPage?.hasMore === true;
  const nextBefore = lastPage?.nextBefore;
  const files = filterPingFiles(
    [...deduped.values()],
    { query: search, category },
    overview.people,
  );

  const loadOlder = async () => {
    if (!hasMore || nextBefore === undefined || loadingOlder) return;
    setLoadingOlder(true);
    setPageError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingFilesPage,
      {
        environmentId,
        input: {
          groupId,
          before: nextBefore,
          ...(lastPage?.scannedCursor ? { scannedCursor: lastPage.scannedCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlderPages((current) =>
        current.length === 0 && data ? [data, result.value] : [...current, result.value],
      );
      return;
    }
    setPageError(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not load older files.")),
    );
  };

  const categories: ReadonlyArray<{
    readonly id: PingFileCategory | "all";
    readonly label: string;
  }> = [
    { id: "all", label: m(msg("All")) },
    { id: "image", label: m(msg("Images")) },
    { id: "pdf", label: m(msg("PDFs")) },
    { id: "video", label: m(msg("Video")) },
    { id: "audio", label: m(msg("Audio")) },
    { id: "code", label: m(msg("Code")) },
    { id: "text", label: m(msg("Text")) },
  ];

  return (
    <ScrollPage gap={12} paddingTop={8} paddingBottom={20} paddingHorizontal={16}>
      <TextInput
        placeholder={m(msg("Search files by name…"))}
        onTextChanged={(change) => setSearch(change.text)}
        layout={{ minHeight: 38 }}
      />
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {categories.map((item) => (
          <Pressable
            key={item.id}
            onPress={() => setCategory(item.id)}
            layout={{ paddingHorizontal: 10, paddingVertical: 5 }}
            style={{
              background: category === item.id ? theme.primary : theme.subtle,
              cornerRadius: 12,
            }}
          >
            <Text
              fontSize={13}
              color={category === item.id ? theme.primaryForeground : theme.foreground}
            >
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {queryResult._tag === "Failure" && data === null ? (
        <View layout={{ gap: 8 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {formatQueryError(queryResult.cause, m)}
          </Text>
          <Button
            compact
            label={m(msg("Try again"))}
            onPress={() => appAtomRegistry.refresh(queryAtom)}
          />
        </View>
      ) : data === null ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : files.length === 0 ? (
        <View layout={{ gap: 8, paddingVertical: 16 }}>
          <Text fontSize={14} color={theme.muted} numberOfLines={0}>
            {hasMore
              ? search || category !== "all"
                ? m(
                    msg`No matching files in the last ${{ count: totalScanned }} messages searched.`,
                  )
                : m(
                    msg`No files in the last ${{ count: totalScanned }} messages searched. Older messages haven't been searched yet.`,
                  )
              : search || category !== "all"
                ? m(msg("No files match your filter."))
                : m(msg("No files have been shared in this conversation yet."))}
          </Text>
        </View>
      ) : (
        <GroupedSection>
          {files.map((file) => {
            const attachment: TeamRelayAttachment = {
              sha256: file.sha256,
              name: file.name,
              mime: file.mime,
              size: file.size,
            };
            const previewable = isPingFilePreviewable(file.category);
            return (
              <ContextMenu
                key={`${file.messageId}:${file.sha256}`}
                items={[
                  ...(previewable ? [{ id: "preview", title: m(msg("Preview")) }] : []),
                  { id: "download", title: m(msg("Download & Share")) },
                  { id: "share", title: m(msg("Share to conversation")) },
                  { id: "jump", title: m(msg("Jump to message")) },
                ]}
                onSelect={(id) => {
                  if (id === "preview") props.onPreview(attachment);
                  else if (id === "download") props.onDownload(attachment);
                  else if (id === "share") props.onShare(attachment);
                  else if (id === "jump") props.onJump(file.messageId);
                }}
              >
                <Pressable
                  onPress={() =>
                    previewable ? props.onPreview(attachment) : props.onDownload(attachment)
                  }
                  layout={{ padding: 12, gap: 4 }}
                >
                  <Text
                    fontSize={15}
                    fontWeight="semibold"
                    color={theme.foreground}
                    numberOfLines={1}
                  >
                    {`📎 ${file.name}`}
                  </Text>
                  <Text fontSize={13} color={theme.muted} numberOfLines={1}>
                    {`${displayName(file.author, overview.people)} · ${formatPingFileSize(file.size)}`}
                  </Text>
                </Pressable>
              </ContextMenu>
            );
          })}
        </GroupedSection>
      )}

      {hasMore && nextBefore !== undefined ? (
        <View layout={{ gap: 6 }}>
          <Text fontSize={12} color={theme.muted} numberOfLines={0}>
            {m(
              msg`Searched the last ${{ count: totalScanned }} messages. Older messages haven't been searched yet.`,
            )}
          </Text>
          <Button
            compact
            label={loadingOlder ? m(msg("Loading…")) : m(msg("Load older"))}
            disabled={loadingOlder}
            onPress={() => void loadOlder()}
          />
        </View>
      ) : null}
      {pageError ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {pageError}
        </Text>
      ) : null}
    </ScrollPage>
  );
}

function ConversationPinsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly overview: TeamRelayChatOverview;
  readonly cards: ReadonlyArray<TeamRelayPersonCard> | undefined;
  readonly canPin: boolean;
  readonly onDownload: (attachment: TeamRelayAttachment) => void;
  readonly onJump: (messageId: string) => void;
  readonly onChanged: () => void;
}) {
  const { environmentId, groupId, overview, cards, canPin } = props;
  const m = useMessages();
  const theme = useTheme();
  const queryAtom = teamRelayEnvironment.pingPinsList({ environmentId, input: { groupId } });
  const queryResult = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(queryResult, () => null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unpinError, setUnpinError] = useState<string | null>(null);
  const avatarOf = messageAvatars(overview.people, cards);

  const unpin = async (eventId: string) => {
    setBusyId(eventId);
    setUnpinError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingPinsSet,
      { environmentId, input: { groupId, eventId, pinned: false } },
      { reportFailure: false },
    );
    setBusyId(null);
    if (result._tag === "Success") {
      props.onChanged();
      return;
    }
    setUnpinError(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not unpin message.")),
    );
  };

  return (
    <ScrollPage gap={12} paddingTop={8} paddingBottom={20} paddingHorizontal={16}>
      {unpinError ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {unpinError}
        </Text>
      ) : null}
      {queryResult._tag === "Failure" && data === null ? (
        <View layout={{ gap: 8 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {formatQueryError(queryResult.cause, m)}
          </Text>
          <Button
            compact
            label={m(msg("Try again"))}
            onPress={() => appAtomRegistry.refresh(queryAtom)}
          />
        </View>
      ) : data === null ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : data.messages.length === 0 ? (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(msg("No pinned messages yet. Choose Pin from a message menu to keep it here."))}
        </Text>
      ) : (
        <GroupedSection>
          {data.messages.map((message) => (
            <View key={message.id} layout={{ padding: 12, gap: 6 }}>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <PingAvatar avatar={avatarOf(message.author)} size={24} />
                <Text
                  fontSize={14}
                  fontWeight="semibold"
                  color={theme.foreground}
                  layout={{ flex: 1 }}
                >
                  {displayName(message.author, overview.people)}
                </Text>
                <RelativeTimeText
                  timestamp={new Date(message.createdAt * 1000).toISOString()}
                  fontSize={12}
                  color={theme.muted}
                />
              </View>
              {message.content ? (
                <Text fontSize={14} color={theme.foreground} numberOfLines={5}>
                  {message.content}
                </Text>
              ) : null}
              {message.attachments.map((attachment) => (
                <Pressable key={attachment.sha256} onPress={() => props.onDownload(attachment)}>
                  <Text fontSize={13} color={theme.primary}>
                    {`📎 ${attachment.name}`}
                  </Text>
                </Pressable>
              ))}
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button compact label={m(msg("Jump"))} onPress={() => props.onJump(message.id)} />
                {canPin ? (
                  <Button
                    compact
                    label={m(msg("Unpin"))}
                    disabled={busyId === message.id}
                    onPress={() => void unpin(message.id)}
                  />
                ) : null}
              </View>
            </View>
          ))}
        </GroupedSection>
      )}
    </ScrollPage>
  );
}

function ConversationLinksTab(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly overview: TeamRelayChatOverview;
  readonly onJump: (messageId: string) => void;
}) {
  const { environmentId, groupId, overview } = props;
  const m = useMessages();
  const theme = useTheme();
  const queryAtom = teamRelayEnvironment.pingLinksList({ environmentId, input: { groupId } });
  const queryResult = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(queryResult, () => null);
  const [olderPages, setOlderPages] = useState<ReadonlyArray<PingLinksListResult>>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const pages = data ? [data, ...olderPages] : olderPages;
  const deduped = new Map<string, PingLinkEntry>();
  for (const page of pages) {
    for (const link of page.links) {
      const key = `${link.messageId}:${link.url}`;
      if (!deduped.has(key)) deduped.set(key, link);
    }
  }
  const countedPages = olderPages.length > 0 ? olderPages : data ? [data] : [];
  const totalScanned = countedPages.reduce((sum, page) => sum + (page.scannedMessages ?? 0), 0);
  const lastPage = pages.at(-1);
  const hasMore = lastPage?.hasMore === true;
  const nextBefore = lastPage?.nextBefore;
  const needle = search.trim().toLowerCase();
  const links = [...deduped.values()].filter(
    (link) =>
      needle === "" ||
      link.url.toLowerCase().includes(needle) ||
      link.host.toLowerCase().includes(needle) ||
      (link.label?.toLowerCase().includes(needle) ?? false) ||
      link.excerpt.toLowerCase().includes(needle),
  );

  const loadOlder = async () => {
    if (!hasMore || nextBefore === undefined || loadingOlder) return;
    setLoadingOlder(true);
    setPageError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingLinksPage,
      {
        environmentId,
        input: {
          groupId,
          before: nextBefore,
          ...(lastPage?.scannedCursor ? { scannedCursor: lastPage.scannedCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlderPages((current) =>
        current.length === 0 && data ? [data, result.value] : [...current, result.value],
      );
      return;
    }
    setPageError(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not load older links.")),
    );
  };

  return (
    <ScrollPage gap={12} paddingTop={8} paddingBottom={20} paddingHorizontal={16}>
      <TextInput
        placeholder={m(msg("Search links…"))}
        onTextChanged={(change) => setSearch(change.text)}
        layout={{ minHeight: 38 }}
      />
      {queryResult._tag === "Failure" && data === null ? (
        <View layout={{ gap: 8 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {formatQueryError(queryResult.cause, m)}
          </Text>
          <Button
            compact
            label={m(msg("Try again"))}
            onPress={() => appAtomRegistry.refresh(queryAtom)}
          />
        </View>
      ) : data === null ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : links.length === 0 ? (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {hasMore
            ? search
              ? m(msg`No matching links in the last ${{ count: totalScanned }} messages searched.`)
              : m(
                  msg`No links in the last ${{ count: totalScanned }} messages searched. Older messages haven't been searched yet.`,
                )
            : search
              ? m(msg("No links match your filter."))
              : m(msg("No links have been shared in this conversation yet."))}
        </Text>
      ) : (
        <GroupedSection>
          {links.map((link) => (
            <ContextMenu
              key={`${link.messageId}:${link.url}`}
              items={[
                { id: "open", title: m(msg("Open link")) },
                { id: "copy", title: m(msg("Copy link")) },
                { id: "jump", title: m(msg("Jump to message")) },
              ]}
              onSelect={(id) => {
                if (id === "open") {
                  const safe = parseSafeHttpUrl(link.url);
                  if (safe) openUrl(safe.href);
                } else if (id === "copy") {
                  copyText(link.url);
                  showBriefToast(m(msg("Link copied")));
                } else if (id === "jump") {
                  props.onJump(link.messageId);
                }
              }}
            >
              <Pressable
                onPress={() => {
                  const safe = parseSafeHttpUrl(link.url);
                  if (safe) openUrl(safe.href);
                }}
                layout={{ padding: 12, gap: 3 }}
              >
                <Text fontSize={15} fontWeight="semibold" color={theme.primary} numberOfLines={1}>
                  {link.label || link.host}
                </Text>
                <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                  {`${link.host} · ${displayName(link.author, overview.people)}`}
                </Text>
                {link.excerpt ? (
                  <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
                    {link.excerpt}
                  </Text>
                ) : null}
              </Pressable>
            </ContextMenu>
          ))}
        </GroupedSection>
      )}
      {hasMore && nextBefore !== undefined ? (
        <Button
          compact
          label={loadingOlder ? m(msg("Loading…")) : m(msg("Load older"))}
          disabled={loadingOlder}
          onPress={() => void loadOlder()}
        />
      ) : null}
      {pageError ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {pageError}
        </Text>
      ) : null}
    </ScrollPage>
  );
}
