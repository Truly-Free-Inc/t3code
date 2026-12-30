import { useAtomValue } from "@effect/atom-react";
import { filterPingFiles, isPingFilePreviewable } from "@t3tools/client-runtime/state/ping-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  teamRelayFailure,
  type TeamRelayLiveState,
} from "@t3tools/client-runtime/state/team-relay";
import {
  displayName,
  newClientOperationId,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { ForwardDestination } from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingFileCategory,
  PingFileEntry,
  PingFilesListResult,
} from "@t3tools/contracts/pingFiles";
import type { TeamRelayAttachment, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { ForwardPickerPanel } from "./MessagingConversationPanels.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import {
  downloadAndSharePingAttachment,
  formatPingFileSize,
  previewPingAttachment,
} from "./pingFilesTransfer.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

function channelDisplayName(groupId: string, overview: TeamRelayChatOverview): string {
  const channel = overview.channels.find((candidate) => candidate.groupId === groupId);
  if (!channel) return groupId;
  if (channel.kind === "dm") {
    const names = channel.members
      .filter((member) => member !== overview.me)
      .map((member) => displayName(member, overview.people));
    return names.length > 0 ? names.join(", ") : channel.name;
  }
  return `#${channel.name}`;
}

/**
 * Global Ping Files browser across every channel and standard DM this person can read.
 * Mounted only while `pingFeatures.files` is on.
 */
export function PingFilesBrowserView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly navigation: StackNavigationProp<DetailRoutes>;
  readonly onOpenConversation: (conversationKey: string) => void;
}) {
  const { environmentId, overview, live, navigation, onOpenConversation } = props;
  const m = useMessages();
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PingFileCategory | "all">("all");
  const [author, setAuthor] = useState("");
  const [groupId, setGroupId] = useState("");
  const [olderState, setOlderState] = useState<{
    readonly scope: string;
    readonly pages: ReadonlyArray<PingFilesListResult>;
  }>({ scope: "", pages: [] });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [sharing, setSharing] = useState<PingFileEntry | null>(null);

  const queryAtom = teamRelayEnvironment.pingFilesList({
    environmentId,
    input: groupId ? { groupId } : {},
  });
  const filesResult = useAtomValue(queryAtom);
  const data = AsyncResult.getOrElse(filesResult, () => null);

  const liveVersion = live?.pingAttachmentsVersion ?? 0;
  const lastVersion = useRef(liveVersion);
  const refresh = useEffectEvent(() => appAtomRegistry.refresh(queryAtom));
  useEffect(() => {
    if (liveVersion !== lastVersion.current) {
      lastVersion.current = liveVersion;
      refresh();
    }
  }, [liveVersion]);

  const readableChannels = overview.channels.filter(
    (channel) => channel.kind !== "t3_thread" && (channel.member || channel.kind === "public"),
  );
  const uniquePeople = overview.people.filter((person) => person.sameAs === undefined);
  const pageScope = `${environmentId}:${overview.me}:${groupId}`;
  const olderPages = olderState.scope === pageScope ? olderState.pages : [];
  const pages = data ? [data, ...olderPages] : olderPages;
  const deduped = new Map<string, PingFileEntry>();
  for (const page of pages) {
    for (const file of page.files) {
      const key = `${file.groupId}:${file.messageId}:${file.sha256}`;
      if (!deduped.has(key)) deduped.set(key, file);
    }
  }
  const countedPages = olderPages.length > 0 ? olderPages : data ? [data] : [];
  const totalScanned = countedPages.reduce((sum, page) => sum + (page.scannedMessages ?? 0), 0);
  const lastPage = pages.at(-1);
  const hasMore = lastPage?.hasMore === true;
  const nextBefore = lastPage?.nextBefore;
  const filtered = filterPingFiles(
    [...deduped.values()],
    {
      query,
      category,
      ...(author ? { author } : {}),
      ...(groupId ? { groupId } : {}),
    },
    overview.people,
  );

  const shareTo = async (destination: ForwardDestination) => {
    if (!sharing) return;
    let destinationGroupId: string | undefined;
    if (destination._tag === "conversation") {
      destinationGroupId = destination.channel.groupId;
    } else {
      const started = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.chatAction,
        { environmentId, input: { _tag: "startDm", people: [destination.person.pubkey] } },
        { reportFailure: false },
      );
      if (started._tag === "Success") destinationGroupId = started.value.groupId;
    }
    if (!destinationGroupId) {
      showBriefToast(m(msg("Couldn't start direct message.")));
      return;
    }
    const shared = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingFileShare,
      {
        environmentId,
        input: {
          sourceGroupId: sharing.groupId,
          destinationGroupId,
          attachment: {
            sha256: sharing.sha256,
            name: sharing.name,
            mime: sharing.mime,
            size: sharing.size,
          },
          clientOperationId: newClientOperationId(),
        },
      },
      { reportFailure: false },
    );
    if (shared._tag === "Success") {
      setSharing(null);
      showBriefToast(m(msg("File shared")));
      return;
    }
    showBriefToast(
      teamRelayFailure(squashAtomCommandFailure(shared)) ?? m(msg("Could not share that file.")),
    );
  };

  if (sharing !== null) {
    return (
      <ForwardPickerPanel
        overview={overview}
        onClose={() => setSharing(null)}
        onSelect={(destination) => void shareTo(destination)}
      />
    );
  }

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
          ...(groupId ? { groupId } : {}),
          before: nextBefore,
          ...(lastPage?.scannedCursor ? { scannedCursor: lastPage.scannedCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setOlderState((current) => ({
        scope: pageScope,
        pages:
          current.scope === pageScope && current.pages.length > 0
            ? [...current.pages, result.value]
            : data
              ? [data, result.value]
              : [result.value],
      }));
      return;
    }
    setPageError(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not load older files.")),
    );
  };

  const categoryLabels: Record<PingFileCategory | "all", string> = {
    all: m(msg("All types")),
    image: m(msg("Images")),
    pdf: m(msg("PDFs")),
    video: m(msg("Video")),
    audio: m(msg("Audio")),
    code: m(msg("Code")),
    text: m(msg("Text")),
    other: m(msg("Other")),
  };
  const selectedAuthor = uniquePeople.find((person) => person.pubkey === author);

  return (
    <View layout={{ gap: 12 }}>
      <Text fontSize={13} color={theme.muted} numberOfLines={0}>
        {m(msg("Files shared across every Ping channel and direct message you can read."))}
      </Text>
      <TextInput
        placeholder={m(msg("Search by file name…"))}
        onTextChanged={(change) => setQuery(change.text)}
        layout={{ minHeight: 38 }}
      />
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        >
          <Text fontSize={13} color={theme.foreground}>
            {`${categoryLabels[category]} ▾`}
          </Text>
          <MenuOverlay
            accessibilityTitle={m(msg("Filter by file type"))}
            items={(Object.keys(categoryLabels) as Array<PingFileCategory | "all">).map((id) => ({
              id,
              title: categoryLabels[id],
              group: "",
              on: category === id,
            }))}
            onSelect={(id) => setCategory(id as PingFileCategory | "all")}
          />
        </View>
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        >
          <Text fontSize={13} color={theme.foreground}>
            {`${selectedAuthor ? selectedAuthor.displayName : m(msg("Anyone"))} ▾`}
          </Text>
          <MenuOverlay
            accessibilityTitle={m(msg("Filter by person"))}
            items={[
              { id: "", title: m(msg("Anyone")), group: "", on: author === "" },
              ...uniquePeople.map((person) => ({
                id: person.pubkey,
                title: person.displayName,
                group: "",
                on: author === person.pubkey,
              })),
            ]}
            onSelect={setAuthor}
          />
        </View>
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        >
          <Text fontSize={13} color={theme.foreground}>
            {`${groupId ? channelDisplayName(groupId, overview) : m(msg("All conversations"))} ▾`}
          </Text>
          <MenuOverlay
            accessibilityTitle={m(msg("Filter by conversation"))}
            items={[
              { id: "", title: m(msg("All conversations")), group: "", on: groupId === "" },
              ...readableChannels.map((channel) => ({
                id: channel.groupId,
                title: channelDisplayName(channel.groupId, overview),
                group: "",
                on: groupId === channel.groupId,
              })),
            ]}
            onSelect={setGroupId}
          />
        </View>
      </View>

      {filesResult._tag === "Failure" && data === null ? (
        <View layout={{ gap: 8 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {formatQueryError(filesResult.cause, m)}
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
      ) : filtered.length === 0 ? (
        <ListMessage
          icon="doc"
          title={
            query || category !== "all" || author || groupId
              ? m(msg("No files match your filters."))
              : m(msg("No files have been shared yet."))
          }
          detail={
            hasMore
              ? m(
                  msg`Searched the last ${{ count: totalScanned }} messages across visible conversations. Older messages haven't been searched yet.`,
                )
              : ""
          }
        />
      ) : (
        <GroupedSection>
          {filtered.map((file) => {
            const attachment: TeamRelayAttachment = {
              sha256: file.sha256,
              name: file.name,
              mime: file.mime,
              size: file.size,
            };
            const previewable = isPingFilePreviewable(file.category);
            return (
              <ContextMenu
                key={`${file.groupId}:${file.messageId}:${file.sha256}`}
                items={[
                  ...(previewable ? [{ id: "preview", title: m(msg("Preview")) }] : []),
                  { id: "download", title: m(msg("Download & Share")) },
                  { id: "share", title: m(msg("Share to conversation")) },
                  { id: "jump", title: m(msg("Open conversation")) },
                ]}
                onSelect={(id) => {
                  if (id === "preview") {
                    void previewPingAttachment(navigation, environmentId, attachment, m);
                  } else if (id === "download") {
                    void downloadAndSharePingAttachment(environmentId, attachment, m);
                  } else if (id === "share") {
                    setSharing(file);
                  } else if (id === "jump") {
                    onOpenConversation(`g:${file.groupId}`);
                  }
                }}
              >
                <Pressable
                  onPress={() =>
                    previewable
                      ? void previewPingAttachment(navigation, environmentId, attachment, m)
                      : void downloadAndSharePingAttachment(environmentId, attachment, m)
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
                    {`${channelDisplayName(file.groupId, overview)} · ${displayName(file.author, overview.people)} · ${formatPingFileSize(file.size)}`}
                  </Text>
                </Pressable>
              </ContextMenu>
            );
          })}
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
    </View>
  );
}
