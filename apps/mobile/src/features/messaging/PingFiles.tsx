import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useAtomValue } from "@effect/atom-react";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { filterPingFiles } from "@t3tools/client-runtime/state/ping-files";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import { displayName, messagingSections } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingFileCategory,
  PingFileEntry,
  PingFilesListResult,
  PingLinksListResult,
} from "@t3tools/contracts/pingFiles";
import { TeamRelayAttachment, type TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { File, UploadType } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { downloadAndShareAttachment } from "../../lib/attachmentDownload";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay } from "./messagingState";

const decodeUpload = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ attachment: TeamRelayAttachment })),
);
type Props = {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  live: TeamRelayLiveState | null;
  groupId?: string;
  open: (groupId: string, message: string) => void;
};
export type PingTab = "messages" | "files" | "links" | "pins" | "bookmarks";
export function PingTabs({
  tab,
  select,
  count,
}: {
  tab: PingTab;
  select: (v: PingTab) => void;
  count: number;
}) {
  const gt = useGT();
  const names: Record<PingTab, string> = {
    messages: gt`Messages`,
    files: gt`Files`,
    pins: count ? gt`Pins (${{ count }})` : gt`Pins`,
    links: gt`Links`,
    bookmarks: gt`Bookmarks`,
  };
  return (
    <View className="border-b border-border-subtle">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 8 }}
      >
        {(Object.keys(names) as PingTab[]).map((id) => (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: id === tab }}
            className="px-3 py-3"
            onPress={() => select(id)}
          >
            <Text
              className={
                id === tab ? "font-t3-bold text-primary-text" : "text-foreground-secondary"
              }
            >
              {names[id]}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

export function usePingTransfer(environmentId: EnvironmentId) {
  const gt = useGT();
  const connection = usePreparedConnection(environmentId);
  const mint = useAtomCommand(relay.pingFileDownloadUrl, { reportFailure: false });
  const start = useAtomCommand(relay.pingFileUploadUrl, { reportFailure: false });
  const url = (path: string) =>
    Option.isSome(connection) ? resolveAssetUrl(connection.value.httpBaseUrl, path) : null;
  const download = async ({ name, mime, sha256 }: TeamRelayAttachment) => {
    const result = await mint({ environmentId, input: { name, mime, sha256, download: true } });
    const address = result._tag === "Success" ? url(result.value.relativeUrl) : null;
    const failed = () =>
      Dialog.alert(
        gt`Couldn't download the file.`,
        chatFailure(result, gt`Try again.`) ?? gt`Try again.`,
      );
    if (!address) return failed();
    try {
      await downloadAndShareAttachment({
        url: address,
        attachment: { name, mimeType: mime },
        signal: new AbortController().signal,
        sourceIdentifier: "messaging-attachment",
      });
    } catch {
      failed();
    }
  };
  const upload = async (
    groupId: string,
    asset: { name: string; uri: string; mimeType?: string },
  ) => {
    const file = new File(asset.uri);
    const mime = asset.mimeType ?? "application/octet-stream";
    const result = await start({
      environmentId,
      input: { groupId, name: asset.name, mime, size: file.size },
    });
    const address = result._tag === "Success" ? url(result.value.relativeUrl) : null;
    if (!address) {
      Dialog.alert(
        gt`Couldn't attach the file.`,
        chatFailure(result, gt`Reconnect and try again.`) ?? gt`Reconnect and try again.`,
      );
      return null;
    }
    const response = await file.upload(address, {
      httpMethod: "POST",
      uploadType: UploadType.BINARY_CONTENT,
      headers: { "Content-Type": mime },
    });
    if (response.status >= 200 && response.status < 300)
      return decodeUpload(response.body).attachment;
    Dialog.alert(gt`Couldn't attach the file.`, response.body);
    return null;
  };
  return {
    download,
    upload: (...args: Parameters<typeof upload>) =>
      upload(...args).catch(() => {
        Dialog.alert(gt`Couldn't attach the file.`, gt`Try again.`);
        return null;
      }),
  };
}

export function useRefreshTab(version: number | undefined, refresh: () => void) {
  const prior = useRef(0);
  const invalidate = useEffectEvent(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh only when the shared relay subscription invalidates this tab.
  useEffect(() => {
    if (prior.current !== (version ?? 0)) {
      prior.current = version ?? 0;
      invalidate();
    }
  }, [version]);
}

export function PingFiles({
  environmentId,
  overview,
  live,
  groupId,
  open,
  links = false,
  search,
}: Props & { links?: boolean; search?: { value: string; set: (value: string) => void } }) {
  const gt = useGT();
  const input = groupId ? { groupId } : {};
  const files = useEnvironmentQuery(links ? null : relay.pingFilesList({ environmentId, input }));
  const urls = useEnvironmentQuery(
    links && groupId ? relay.pingLinksList({ environmentId, input: { groupId } }) : null,
  );
  const first = links ? urls : files;
  useRefreshTab(links ? live?.pingLinksVersion : live?.pingAttachmentsVersion, first.refresh);
  const olderFiles = useAtomCommand(relay.pingFilesPage, { reportFailure: false });
  const olderLinks = useAtomCommand(relay.pingLinksPage, { reportFailure: false });
  const [older, setOlder] = useState<readonly (PingFilesListResult | PingLinksListResult)[]>([]);
  const [busy, setBusy] = useState(false);
  const [local, editLocal] = useState("");
  const query = search?.value ?? local;
  const setQuery = search?.set ?? editLocal;
  const [category, setCategory] = useState<PingFileCategory | "all">("all");
  const [sharing, setSharing] = useState<PingFileEntry | null>(null);
  const { download } = usePingTransfer(environmentId);
  const allowed = useAtomValue(relay.pingFileShare.permissionAtom(environmentId));
  const pages = first.data ? [first.data, ...older] : older;
  const last = pages.at(-1);
  const load = async () => {
    if (!last?.hasMore || last.nextBefore === undefined || busy) return;
    const cursor = {
      before: last.nextBefore,
      ...(last.scannedCursor ? { scannedCursor: last.scannedCursor } : {}),
    };
    setBusy(true);
    const result =
      links && groupId
        ? await olderLinks({ environmentId, input: { groupId, ...cursor } })
        : await olderFiles({ environmentId, input: { ...input, ...cursor } });
    setBusy(false);
    if (result._tag === "Success")
      setOlder((current) => [
        ...(current.length === 0 && first.data ? [first.data] : current),
        result.value,
      ]);
    else
      Dialog.alert(
        gt`Couldn't load older messages.`,
        chatFailure(result, gt`Try again.`) ?? undefined,
      );
  };
  const titles = new Map(
    messagingSections(overview).flatMap((s) => s.rows.map((row) => [row.key, row.title] as const)),
  );
  const categories: Record<PingFileCategory | "all", string> = {
    all: gt`All`,
    image: gt`Images`,
    pdf: gt`PDFs`,
    video: gt`Video`,
    audio: gt`Audio`,
    text: gt`Text`,
    code: gt`Code`,
    other: gt`Other`,
  };
  const fileRows = pages.flatMap((page) => ("files" in page ? page.files : []));
  const linkRows = pages.flatMap((page) => ("links" in page ? page.links : []));
  const rows = links
    ? linkRows.filter((link) =>
        (link.url + " " + (link.label ?? "") + " " + link.excerpt)
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : filterPingFiles(fileRows, { query, category });
  const unique = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const id = row.messageId + ":" + ("url" in row ? row.url : row.sha256);
    if (!unique.has(id)) unique.set(id, row);
  }
  return (
    <View className="flex-1 gap-2 px-4">
      <AppTextInput
        placeholder={links ? gt`Filter links` : gt`Filter files`}
        accessibilityLabel={links ? gt`Filter links` : gt`Filter files`}
        value={query}
        onChangeText={setQuery}
        className="mt-2 min-h-10 rounded-xl bg-subtle px-3 text-foreground"
      />
      {!links ? (
        <View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {(Object.keys(categories) as (keyof typeof categories)[]).map((id) => (
              <Button
                key={id}
                label={categories[id]}
                tone={category === id ? "secondary" : "text"}
                size="compact"
                onPress={() => setCategory(id)}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}
      {first.error ? (
        <>
          <Text>{first.error}</Text>
          <Button label={gt`Retry`} onPress={first.refresh} />
        </>
      ) : !first.data ? (
        <ActivityIndicator />
      ) : (
        <LegendList
          estimatedItemSize={88}
          renderScrollComponent={NativeScrollView}
          extraData={{ titles, overview, allowed }}
          data={[...unique]}
          keyExtractor={([key]) => key}
          keyboardShouldPersistTaps="handled"
          onRefresh={first.refresh}
          refreshing={first.isPending}
          ListHeaderComponent={
            !links && last?.hasMore ? (
              <Text accessibilityLiveRegion="polite" className="py-3 text-foreground-muted">
                {unique.size
                  ? gt`Partial results. Older files may be missing.`
                  : gt`No matching files in the messages checked. Older files may be missing.`}
              </Text>
            ) : null
          }
          ListEmptyComponent={
            links || !last?.hasMore ? (
              <Text className="py-5">
                {links ? gt`No matching links.` : gt`No matching files.`}
              </Text>
            ) : null
          }
          ListFooterComponent={
            last?.hasMore ? (
              <Button label={gt`Load older`} loading={busy} onPress={() => void load()} />
            ) : undefined
          }
          renderItem={({ item: [, row] }) => (
            <View className="gap-1 border-b border-border-subtle py-3">
              <Pressable
                accessibilityRole={"url" in row ? "link" : "button"}
                onPress={() => {
                  if ("url" in row) void tryOpenWebLink(row.url);
                  else void download(row);
                }}
              >
                <Text className="font-t3-medium text-primary-text" numberOfLines={2}>
                  {"url" in row ? row.label || row.url : row.name}
                </Text>
                {"url" in row ? <Text numberOfLines={1}>{row.host}</Text> : null}
                <Text className="text-xs text-foreground-muted">
                  {titles.get("g:" + row.groupId)} · {displayName(row.author, overview.people)} ·{" "}
                  {new Date(row.createdAt * 1000).toLocaleDateString()}
                </Text>
              </Pressable>
              <View className="flex-row flex-wrap">
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Open message`}
                  onPress={() => open(row.groupId, row.messageId)}
                />
                {allowed && "sha256" in row ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Share`}
                    onPress={() => setSharing(row)}
                  />
                ) : null}
              </View>
            </View>
          )}
        />
      )}
      {sharing ? (
        <ShareFile
          environmentId={environmentId}
          file={sharing}
          overview={overview}
          close={() => setSharing(null)}
        />
      ) : null}
    </View>
  );
}

function ShareFile({
  environmentId,
  file,
  overview,
  close,
}: Pick<Props, "environmentId" | "overview"> & { file: PingFileEntry; close: () => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const share = useAtomCommand(relay.pingFileShare, { reportFailure: false });
  const { name, mime, sha256, size } = file;
  const send = async (destinationGroupId: string) => {
    setBusy(true);
    const result = await share({
      environmentId,
      input: {
        sourceGroupId: file.groupId,
        destinationGroupId,
        attachment: { name, mime, sha256, size },
      },
    });
    setBusy(false);
    if (result._tag === "Success") close();
    else
      Dialog.alert(gt`Couldn't share the file.`, chatFailure(result, gt`Try again.`) ?? undefined);
  };
  const targets = messagingSections(overview)
    .flatMap((s) => s.rows)
    .filter(
      (r) =>
        r.joined &&
        !r.archived &&
        r.kind !== "confidential" &&
        r.title.toLowerCase().includes(query.toLowerCase()),
    );
  return (
    <Sheet open title={gt`Share ${{ name }}`} onClose={close}>
      <View className="gap-2 px-5 pb-6">
        <AppTextInput
          className="min-h-10 rounded-xl bg-subtle px-3 text-foreground"
          placeholder={gt`Find a conversation`}
          accessibilityLabel={gt`Find a conversation`}
          value={query}
          onChangeText={setQuery}
        />
        <LegendList
          estimatedItemSize={88}
          renderScrollComponent={NativeScrollView}
          extraData={{ busy }}
          style={{ maxHeight: 350 }}
          data={targets}
          keyExtractor={(r) => r.key}
          renderItem={({ item }) => (
            <Button
              disabled={busy}
              label={item.title}
              tone="text"
              onPress={() => void send(item.key.slice(2))}
            />
          )}
        />
      </View>
    </Sheet>
  );
}

export function usePinMessage(environmentId: EnvironmentId) {
  const gt = useGT();
  const update = useAtomCommand(relay.pingPinsSet, { reportFailure: false });
  return async (groupId: string, eventId: string, pinned: boolean) => {
    const result = await update({ environmentId, input: { groupId, eventId, pinned } });
    if (result._tag === "Failure")
      Dialog.alert(
        pinned ? gt`Couldn't pin the message` : gt`Couldn't unpin the message`,
        chatFailure(result, gt`Try again.`) ?? undefined,
      );
  };
}

export function PingPins({
  environmentId,
  overview,
  live,
  groupId,
  open,
  canPin,
}: Props & { groupId: string; canPin: boolean }) {
  const gt = useGT();
  const query = useEnvironmentQuery(relay.pingPinsList({ environmentId, input: { groupId } }));
  useRefreshTab(live?.pingPinsVersion, query.refresh);
  const update = usePinMessage(environmentId);
  if (query.error)
    return (
      <>
        <Text>{query.error}</Text>
        <Button label={gt`Retry`} onPress={query.refresh} />
      </>
    );
  if (!query.data) return <ActivityIndicator />;
  return (
    <LegendList
      estimatedItemSize={88}
      renderScrollComponent={NativeScrollView}
      extraData={{ overview, canPin }}
      data={query.data.messages}
      keyExtractor={(m) => m.id}
      ListEmptyComponent={<Text className="p-5">{gt`No pinned messages.`}</Text>}
      renderItem={({ item }) => (
        <View className="border-b border-border-subtle px-4 py-3">
          <Pressable
            accessibilityRole="button"
            onPress={() => open(groupId, item.rootId ?? item.id)}
          >
            <Text className="font-t3-medium">{displayName(item.author, overview.people)}</Text>
            <Text numberOfLines={4}>
              {item.content || item.attachments[0]?.name || gt`Attachment`}
            </Text>
          </Pressable>
          {canPin ? (
            <Button
              label={gt`Unpin`}
              tone="text"
              size="compact"
              onPress={() => void update(groupId, item.id, false)}
            />
          ) : null}
        </View>
      )}
    />
  );
}

export function useFileMessage(
  environmentId: EnvironmentId,
  open: (key: string, root: string) => void,
) {
  const gt = useGT();
  const lookup = useAtomCommand(relay.chatHistoryPage, { reportFailure: false });
  return async (groupId: string, eventId: string) => {
    // File and link entries name a message, which can itself be a reply. Thread history returns that exact event.
    const result = await lookup({
      environmentId,
      input: { conversation: { _tag: "group", groupId }, threadRootId: eventId },
    });
    const message =
      result._tag === "Success" ? result.value.messages.find((m) => m.id === eventId) : null;
    if (message) open("g:" + groupId, message.rootId ?? message.id);
    else
      Dialog.alert(
        gt`Couldn't open the message.`,
        chatFailure(result, gt`The message is unavailable.`) ?? undefined,
      );
  };
}
