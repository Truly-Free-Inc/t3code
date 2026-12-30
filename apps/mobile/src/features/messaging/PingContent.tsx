import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  messagePreviewLinks,
  pingLinkHost,
  pingSummaryKey,
  pingSummaryModel,
  pingUnreadAfter,
} from "@t3tools/client-runtime/state/ping-content";
import { inboxPeople } from "@t3tools/client-runtime/state/ping-inbox";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { PingLinkPreviewInput } from "@t3tools/contracts/pingContent";
import type {
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayReadCursor,
} from "@t3tools/contracts/teamRelayChat";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Button } from "../../components/ui/Button";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay, usePingFeatures } from "./messagingState";

type Place = { environmentId: EnvironmentId; groupId: string };

export function PreviewSetting({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const on = usePingFeatures(environmentId);
  if (!on("linkPreviews") || !config) return null;
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1 gap-1">
        <Text className="font-t3-medium">{gt`Link previews`}</Text>
        <Text className="text-xs text-foreground-muted">{gt`Your computer visits linked pages to show previews in Ping. This applies to all your conversations on that computer.`}</Text>
      </View>
      <NativeSwitch
        accessibilityLabel={gt`Link previews`}
        disabled={!allowed || isManagedSettingPath(config.managedPolicy, "messagingLinkPreviews")}
        value={config.settings.messagingLinkPreviews}
        onValueChange={async (value) => {
          const failure = chatFailure(
            await update({ environmentId, input: { patch: { messagingLinkPreviews: value } } }),
            gt`Couldn’t change the link preview setting.`,
          );
          if (failure) Dialog.alert(failure);
        }}
      />
    </View>
  );
}

export function LinkCards({
  environmentId,
  groupId,
  message,
  canHide,
}: Place & { message: TeamRelayChatMessage; canHide: boolean }) {
  const gt = useGT();
  const enabled = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.settings.messagingLinkPreviews === true,
  );
  const allowed = useAtomValue(relay.hidePingLinkPreviews.permissionAtom(environmentId));
  const hide = useAtomCommand(relay.hidePingLinkPreviews, { reportFailure: false });
  if (!enabled) return null;
  const links = messagePreviewLinks(message);
  if (!links.length) return null;
  const hidden = message.linkPreviewsHidden === true;
  return (
    <View className="gap-1">
      {!hidden
        ? links.map((url) => (
            <Card
              key={url}
              environmentId={environmentId}
              input={{ conversation: { _tag: "group", groupId }, eventId: message.id, url }}
            />
          ))
        : null}
      {canHide && allowed ? (
        <Button
          tone="text"
          size="compact"
          label={hidden ? gt`Show link previews` : gt`Hide link previews`}
          onPress={async () => {
            const failure = chatFailure(
              await hide({
                environmentId,
                input: { groupId, eventId: message.id, hidden: !hidden },
              }),
              gt`Couldn’t change the link previews.`,
            );
            if (failure) Dialog.alert(failure);
          }}
        />
      ) : null}
    </View>
  );
}

function Card(target: { environmentId: EnvironmentId; input: PingLinkPreviewInput }) {
  const preview = useEnvironmentQuery(relay.pingLinkPreview(target)).data?.preview;
  const image = useEnvironmentQuery(preview?.hasImage ? relay.pingLinkPreviewImage(target) : null)
    .data?.image;
  if (!preview) return null;
  const { url } = target.input;
  return (
    <Pressable
      accessibilityRole="link"
      className="flex-row items-center gap-2 rounded-xl bg-subtle p-3"
      onPress={() => void tryOpenWebLink(url)}
    >
      <View className="flex-1 gap-1">
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {pingLinkHost(url)}
        </Text>
        {preview.title || preview.siteName ? (
          <Text numberOfLines={2} className="font-t3-medium">
            {preview.title || preview.siteName}
          </Text>
        ) : null}
        {preview.description ? (
          <Text numberOfLines={3} className="text-sm">
            {preview.description}
          </Text>
        ) : null}
      </View>
      {image ? (
        <Image
          source={{ uri: "data:" + image.mime + ";base64," + image.dataBase64 }}
          style={{ width: 72, height: 72, borderRadius: 8 }}
        />
      ) : null}
    </Pressable>
  );
}

export function PingSummaryPanel({
  environmentId,
  groupId,
  overview,
  rootId,
  cursor,
  messages,
  open,
}: Place & {
  overview: TeamRelayChatOverview;
  rootId: string | null;
  cursor: TeamRelayReadCursor | undefined;
  messages: readonly TeamRelayChatMessage[];
  open: (eventId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const allowed = useAtomValue(relay.summarizePing.permissionAtom(environmentId));
  const run = useAtomCommand(relay.summarizePing, { reportFailure: false });
  const conversation = { _tag: "group" as const, groupId };
  const [summary, show] = useAtom(
    relay.pingSummary(pingSummaryKey(environmentId, overview.me, conversation, rootId)),
  );
  const [unread] = useState(() =>
    pingUnreadAfter({ messages, cursor, mine: inboxPeople(overview).mine, threadRootId: rootId }),
  );
  const [choice, pick] = useState<number | "unread">(unread === null ? 7 : "unread");
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop provider work when the person dismisses the settings sheet.
  useEffect(() => () => request.current?.abort(), []);
  const selection = config?.settings.textGenerationModelSelection;
  if (!allowed) return null;
  const name = (model: NonNullable<typeof selection>) =>
    pingSummaryModel(model, providers ?? [], config?.settings.textGenerators, m);
  const target = selection ? name(selection) : null;
  const actual = summary?.modelSelection ? name(summary.modelSelection) : null;
  const start = async () => {
    if (!selection) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    fail(null);
    const result = await run(
      {
        environmentId,
        input: {
          conversation,
          ...(rootId ? { threadRootId: rootId } : {}),
          modelSelection: selection,
          range:
            choice === "unread"
              ? { _tag: "unread", after: unread ?? 0 }
              : { _tag: "days", days: choice },
        },
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result._tag === "Success") show(result.value);
    else fail(chatFailure(result, gt`Couldn't summarize these messages.`));
  };
  return (
    <View className="gap-2">
      <Text className="font-t3-medium">
        {rootId ? gt`Summarize thread` : gt`Summarize conversation`}
      </Text>
      {target ? (
        <Text>{gt`Your computer will send messages to ${{ provider: target.provider }} for ${{ model: target.model }} to summarize. Only you see the summary.`}</Text>
      ) : (
        <Text>{gt`Choose a text generation model on your computer first.`}</Text>
      )}
      {target ? (
        <>
          <View className="flex-row flex-wrap gap-2">
            {unread !== null ? (
              <Button
                disabled={busy}
                size="compact"
                tone={choice === "unread" ? "primary" : "secondary"}
                label={gt`Unread`}
                onPress={() => pick("unread")}
              />
            ) : null}
            {[1, 3, 7, 30].map((days) => (
              <Button
                key={days}
                disabled={busy}
                size="compact"
                tone={days === choice ? "primary" : "secondary"}
                label={days === 1 ? gt`1 day` : gt`${{ days }} days`}
                onPress={() => pick(days)}
              />
            ))}
          </View>
          {busy ? (
            <Button
              label={gt`Stop summarizing`}
              onPress={() => {
                request.current?.abort();
                setBusy(false);
              }}
            />
          ) : (
            <Button label={gt`Summarize`} onPress={() => void start()} />
          )}
        </>
      ) : null}
      {failure ? <Text className="text-danger-foreground">{failure}</Text> : null}
      {summary ? (
        <View className="gap-2 rounded-xl bg-subtle p-3">
          {actual ? (
            <Text>
              {actual.provider} · {actual.model}
            </Text>
          ) : null}
          {summary.truncated ? <Text>{gt`Older messages were left out.`}</Text> : null}
          {!summary.messageCount ? (
            <Text>{gt`No messages in this range.`}</Text>
          ) : !summary.points.length ? (
            <Text>{gt`Nothing to report in this range.`}</Text>
          ) : null}
          {summary.points.map((point) => (
            <View key={point.text + point.messages.map((m) => m.eventId).join()} className="gap-1">
              <Text selectable>{point.text}</Text>
              {point.messages.map((message) => (
                <Pressable
                  accessibilityRole="link"
                  key={message.eventId}
                  onPress={() => open(message.eventId)}
                >
                  <Text className="text-sm text-primary-text">
                    {displayName(message.author, overview.people)} ·{" "}
                    {new Date(message.createdAt * 1000).toLocaleString()}
                  </Text>
                </Pressable>
              ))}
            </View>
          ))}
          <Button label={gt`Dismiss`} tone="text" onPress={() => show(null)} />
        </View>
      ) : null}
    </View>
  );
}

export function HuddleStatus({
  environmentId,
  groupId,
  overview,
}: Place & { overview: TeamRelayChatOverview }) {
  const gt = useGT();
  const huddle = useAtomValue(relay.huddleIn(environmentId, groupId));
  if (!huddle?.participants.length) return null;
  const names = [...new Set(huddle.participants.map((p) => p.pubkey))]
    .map((key) => displayName(key, overview.people))
    .join(", ");
  return (
    <View className="gap-1 bg-subtle px-4 py-2">
      <Text numberOfLines={2} className="font-t3-medium">{gt`In a huddle: ${{ names }}`}</Text>
      <Text className="text-xs text-foreground-muted">{gt`Join on desktop or web.`}</Text>
    </View>
  );
}
