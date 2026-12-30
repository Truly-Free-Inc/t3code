import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import { filterPingFiles, isPingFilePreviewable } from "@t3tools/client-runtime/state/ping-files";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { PingFileCategory, PingFileEntry } from "@t3tools/contracts/pingFiles";
import {
  teamRelayConversationKey,
  type TeamRelayAttachment,
} from "@t3tools/contracts/teamRelayChat";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { DownloadIcon, EyeIcon, ForwardIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useComms } from "../../comms/CommsPage";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Skeleton } from "../../ui/skeleton";
import { toastManager } from "../../ui/toast";
import { WorkspacePageContainer } from "../../WorkspacePageContainer";
import { TeamRelayShareFileDialog } from "../TeamRelayForwardDialog";
import { channelTitle, displayName } from "../teamRelayChat.logic";
import { triggerPingFileDownload } from "./PingFilesHttp";
import { PingFilesPreviewDialog } from "./PingFilesPreviewDialog";
import { categoryIcon, formatFileSize } from "./PingTabs";

/**
 * `/ping/files`: browse files across every Ping channel and standard DM this person can read,
 * with search by name and filters by type, person and conversation.
 */
export function PingFilesBrowser() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId } = useComms();
  const config = useServerConfigs().get(environmentId);
  const filesEnabled = isPingFeatureOn(config, "files");

  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
    messages,
  );
  const filesQuery = useEnvironmentQuery(
    filesEnabled ? teamRelayEnvironment.pingFilesList({ environmentId, input: {} }) : null,
    messages,
  );

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PingFileCategory | "all">("all");
  const [author, setAuthor] = useState("");
  const [groupId, setGroupId] = useState("");
  const [previewing, setPreviewing] = useState<PingFileEntry | null>(null);
  const [sharing, setSharing] = useState<PingFileEntry | null>(null);

  if (config !== undefined && !filesEnabled) {
    return <Navigate to="/ping/chat" replace />;
  }

  const data = overview.data;
  const readableChannels = (data?.channels ?? []).filter(
    (channel) => channel.kind !== "t3_thread" && (channel.member || channel.kind === "public"),
  );
  const channelNames = new Map(
    readableChannels.map((channel) => [
      channel.groupId,
      channel.kind === "dm" ? channelTitle(channel, data!) : `#${channelTitle(channel, data!)}`,
    ]),
  );
  const uniquePeople = (data?.people ?? []).filter((person) => person.sameAs === undefined);
  const filtered = filterPingFiles(
    filesQuery.data?.files ?? [],
    {
      query,
      category,
      ...(author ? { author } : {}),
      ...(groupId ? { groupId } : {}),
    },
    data?.people ?? [],
  );

  const jumpTo = (targetGroupId: string, messageId: string) => {
    void navigate({
      to: "/ping/chat",
      search: {
        c: teamRelayConversationKey({ _tag: "group", groupId: targetGroupId }),
        m: messageId,
      },
    });
  };

  const download = async (attachment: TeamRelayAttachment) => {
    const ok = await triggerPingFileDownload(environmentId, attachment);
    if (!ok) toastManager.add({ type: "error", title: gt`Could not download file.` });
  };

  return (
    <div className="topbar-scroll-fade flex-1 overflow-y-auto">
      <WorkspacePageContainer width="wide" className="gap-5 py-6">
        <header className="grid gap-1">
          <h1 className="font-semibold text-xl">
            <T>Files</T>
          </h1>
          <p className="text-messaging-muted text-sm">
            <T>Files shared across every Ping channel and direct message you can read.</T>
          </p>
        </header>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            aria-label={gt`Search files by name`}
            placeholder={gt`Search by file name…`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <select
            aria-label={gt`Filter by file type`}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={category}
            onChange={(event) => setCategory(event.currentTarget.value as PingFileCategory | "all")}
          >
            <option value="all">{gt`All types`}</option>
            <option value="image">{gt`Images`}</option>
            <option value="pdf">{gt`PDFs`}</option>
            <option value="video">{gt`Video`}</option>
            <option value="audio">{gt`Audio`}</option>
            <option value="code">{gt`Code`}</option>
            <option value="text">{gt`Text`}</option>
            <option value="other">{gt`Other`}</option>
          </select>
          <select
            aria-label={gt`Filter by person`}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={author}
            onChange={(event) => setAuthor(event.currentTarget.value)}
          >
            <option value="">{gt`Anyone`}</option>
            {uniquePeople.map((person) => (
              <option key={person.pubkey} value={person.pubkey}>
                {person.displayName}
              </option>
            ))}
          </select>
          <select
            aria-label={gt`Filter by conversation`}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={groupId}
            onChange={(event) => setGroupId(event.currentTarget.value)}
          >
            <option value="">{gt`All conversations`}</option>
            {readableChannels.map((channel) => (
              <option key={channel.groupId} value={channel.groupId}>
                {channelNames.get(channel.groupId) ?? channel.name}
              </option>
            ))}
          </select>
        </div>

        {filesQuery.isPending && filesQuery.data === null ? (
          <div className="grid gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : filesQuery.error && filesQuery.data === null ? (
          <div className="grid justify-items-start gap-2 rounded-lg border p-4" role="alert">
            <p className="text-destructive text-sm">
              {teamRelayFailure(filesQuery.failure) ?? filesQuery.error}
            </p>
            <Button size="xs" variant="outline" onClick={() => filesQuery.refresh()}>
              <T>Try again</T>
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <p className="rounded-lg border p-8 text-center text-messaging-muted text-sm">
            {query || category !== "all" || author || groupId
              ? gt`No files match your filters.`
              : gt`No files have been shared yet.`}
          </p>
        ) : (
          <ul className="grid gap-2">
            {filtered.map((file) => {
              const Icon = categoryIcon(file.category);
              const attachment: TeamRelayAttachment = {
                sha256: file.sha256,
                name: file.name,
                mime: file.mime,
                size: file.size,
              };
              return (
                <li
                  key={`${file.groupId}:${file.messageId}:${file.sha256}`}
                  className="flex flex-wrap items-center gap-3 rounded-lg border bg-messaging-elevated px-3 py-2.5"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-info/10 text-info-foreground">
                    <Icon aria-hidden className="size-5" />
                  </span>
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate font-semibold text-sm">{file.name}</span>
                    <span className="truncate text-messaging-muted text-xs">
                      {channelNames.get(file.groupId) ?? file.groupId} ·{" "}
                      {displayName(file.author, data?.people ?? [])} · {formatFileSize(file.size)} ·{" "}
                      {new Date(file.createdAt * 1000).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {isPingFilePreviewable(file.category) ? (
                      <Button size="xs" variant="outline" onClick={() => setPreviewing(file)}>
                        <EyeIcon />
                        <T>Preview</T>
                      </Button>
                    ) : null}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Download ${{ name: file.name }}`}
                      onClick={() => void download(attachment)}
                    >
                      <DownloadIcon />
                    </Button>
                    {data ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Share ${{ name: file.name }}`}
                        onClick={() => setSharing(file)}
                      >
                        <ForwardIcon />
                      </Button>
                    ) : null}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Jump to message`}
                      onClick={() => jumpTo(file.groupId, file.messageId)}
                    >
                      <MessageSquareIcon />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </WorkspacePageContainer>

      {previewing ? (
        <PingFilesPreviewDialog
          environmentId={environmentId}
          attachment={{
            sha256: previewing.sha256,
            name: previewing.name,
            mime: previewing.mime,
            size: previewing.size,
          }}
          onDownload={() =>
            void download({
              sha256: previewing.sha256,
              name: previewing.name,
              mime: previewing.mime,
              size: previewing.size,
            })
          }
          onShare={data ? () => setSharing(previewing) : undefined}
          onJump={() => jumpTo(previewing.groupId, previewing.messageId)}
          onClose={() => setPreviewing(null)}
        />
      ) : null}

      {sharing && data ? (
        <TeamRelayShareFileDialog
          environmentId={environmentId}
          overview={data}
          sourceGroupId={sharing.groupId}
          attachment={{
            sha256: sharing.sha256,
            name: sharing.name,
            mime: sharing.mime,
            size: sharing.size,
          }}
          onClose={() => setSharing(null)}
        />
      ) : null}
    </div>
  );
}
