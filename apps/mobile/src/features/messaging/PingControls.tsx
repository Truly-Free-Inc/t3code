import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PING_EMOJI_BYTES,
  PingEmojiMime,
  PingEmojiName,
  type PingEmoji,
  type PingWebhookInput,
  type PingWebhookResult,
} from "@t3tools/contracts/pingAdmin";
import type { TeamRelayChatAction, TeamRelayChatChannel } from "@t3tools/contracts/teamRelayChat";
import * as Schema from "effect/Schema";
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useState } from "react";
import { Image, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay, usePingFeatures } from "./messagingState";

type Context = { environmentId: EnvironmentId; catalog: readonly PingEmoji[] };
const validName = Schema.is(PingEmojiName);
const validMime = Schema.is(PingEmojiMime);

const images = new Map<string, Promise<string | null>>();
export function EmojiImage({
  environmentId,
  emoji,
}: {
  environmentId: EnvironmentId;
  emoji: PingEmoji;
}) {
  const [source, setSource] = useState<{ hash: string; uri: string } | null>(null);
  const { sha256, mime, name } = emoji;
  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the authenticated image only while the glyph is visible.
  useEffect(() => {
    let active = true;
    const key = JSON.stringify([environmentId, sha256, mime]);
    let pending = images.get(key);
    if (!pending) {
      pending = runAtomCommand(
        registry,
        relay.chatAction,
        { environmentId, input: { _tag: "download", sha256 } },
        { reportFailure: false },
      ).then((result) => {
        const file = result._tag === "Success" ? result.value.file : null;
        if (!file || file.mime !== mime) {
          images.delete(key);
          return null;
        }
        return "data:" + mime + ";base64," + file.dataBase64;
      });
      images.set(key, pending);
      if (images.size > 32) images.delete(images.keys().next().value!);
    }
    void pending.then((uri) => {
      if (active && uri) setSource({ hash: sha256, uri });
    });
    return () => {
      active = false;
    };
  }, [environmentId, registry, sha256, mime]);
  return source?.hash === sha256 ? (
    <Image
      accessibilityLabel={":" + name + ":"}
      source={{ uri: source.uri }}
      style={{ width: 24, height: 24 }}
    />
  ) : (
    <Text>:{name}:</Text>
  );
}

export function EmojiPicker({
  environmentId,
  catalog,
  pick,
  admin,
}: Context & ({ admin: true; pick?: never } | { admin?: false; pick: (name: string) => void })) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(24);
  const [busy, setBusy] = useState(false);
  const act = useAtomCommand(relay.chatAction, { reportFailure: false });
  const update = async (input: Extract<TeamRelayChatAction, { _tag: "setEmoji" }>) => {
    setBusy(true);
    const result = await act({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure")
      Dialog.alert(gt`Couldn't update emoji.`, chatFailure(result, gt`Try again.`) ?? undefined);
    else setQuery("");
  };
  const add = async () => {
    const selection = await getDocumentAsync({ type: "image/*", copyToCacheDirectory: true });
    const asset = selection.assets?.[0];
    if (!asset) return;
    const file = new File(asset.uri);
    if (!validMime(asset.mimeType) || file.size > PING_EMOJI_BYTES) {
      Dialog.alert(gt`Choose a PNG, JPEG, WebP or GIF of at most 256 KiB.`);
      return;
    }
    await update({
      _tag: "setEmoji",
      name: query,
      image: { mime: asset.mimeType, dataBase64: await file.base64() },
    });
  };
  const matches = catalog.filter((e) => e.name.includes(query));
  return (
    <View className="gap-2">
      <Text className="font-t3-medium">{gt`Custom emoji`}</Text>
      <AppTextInput
        accessibilityLabel={gt`Emoji name`}
        placeholder={gt`Emoji name`}
        autoCapitalize="none"
        autoCorrect={false}
        value={query}
        onChangeText={(q) => {
          setQuery(q.toLowerCase());
          setLimit(24);
        }}
        className="min-h-10 rounded-xl bg-subtle px-3 text-foreground"
      />
      {admin ? (
        <>
          <Text className="text-xs text-foreground-muted">{gt`Use 2–32 lowercase letters, numbers, plus signs, hyphens or underscores.`}</Text>
          <Button
            size="compact"
            label={matches.some((e) => e.name === query) ? gt`Replace image` : gt`Add image`}
            disabled={!validName(query) || busy}
            onPress={() => void add().catch(() => Dialog.alert(gt`Couldn't read this image.`))}
          />
        </>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {matches.slice(0, limit).map((emoji) =>
          admin ? (
            <View key={emoji.name} className="w-full flex-row items-center gap-2">
              <EmojiImage environmentId={environmentId} emoji={emoji} />
              <Text className="flex-1">{emoji.name}</Text>
              <Button
                tone="text"
                disabled={busy}
                size="compact"
                label={gt`Remove`}
                onPress={() => void update({ _tag: "setEmoji", name: emoji.name, image: null })}
              />
            </View>
          ) : (
            <Pressable
              key={emoji.name}
              accessibilityLabel={gt`React with ${{ name: emoji.name }}`}
              accessibilityRole="button"
              onPress={() => pick(":" + emoji.name + ":")}
              className="min-h-10 min-w-10 items-center justify-center rounded-xl bg-subtle"
            >
              <EmojiImage environmentId={environmentId} emoji={emoji} />
            </Pressable>
          ),
        )}
      </View>
      {matches.length > limit ? (
        <Button label={gt`Show more`} size="compact" onPress={() => setLimit(limit + 24)} />
      ) : null}
    </View>
  );
}

export function PingControls({
  environmentId,
  channel,
  catalog,
  orgAdmin,
}: Context & { channel: TeamRelayChatChannel | undefined; orgAdmin: boolean }) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const allowed = useAtomValue(relay.chatAction.permissionAtom(environmentId));
  const hooks = useAtomValue(relay.pingWebhooks.permissionAtom(environmentId));
  const act = useAtomCommand(relay.chatAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const run = async (input: TeamRelayChatAction) => {
    setBusy(true);
    const result = await act({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure")
      Dialog.alert(
        gt`Couldn't update the channel.`,
        chatFailure(result, gt`Try again.`) ?? undefined,
      );
  };
  if (!channel || channel.kind === "dm") return null;
  const { groupId, archived, member } = channel;
  const admin = on("channelAdmin") && allowed;
  const toggle = (field: "posting" | "mentionAll", label: string) => (
    <View className="flex-row items-center gap-2">
      <Text className="flex-1">{label}</Text>
      <NativeSwitch
        accessibilityLabel={label}
        disabled={busy}
        value={channel[field] === "admins"}
        onValueChange={(checked) =>
          void run({
            _tag: "channelRules",
            groupId,
            ...(field === "posting"
              ? { posting: checked ? "admins" : "everyone" }
              : { mentionAll: checked ? "admins" : "everyone" }),
          })
        }
      />
    </View>
  );
  return (
    <>
      {admin && member && channel.admin && !archived ? (
        <View className="gap-3">
          <Text className="font-t3-medium">{gt`Channel permissions`}</Text>
          {toggle("posting", gt`Only admins can start posts`)}
          {toggle("mentionAll", gt`Only admins can mention everyone`)}
        </View>
      ) : null}
      {orgAdmin && (admin || (allowed && on("slashCommands") && archived)) ? (
        <Button
          disabled={busy}
          label={archived ? gt`Restore channel` : gt`Archive channel`}
          onPress={() =>
            archived
              ? void run({ _tag: "restoreChannel", groupId })
              : void Dialog.confirm({
                  title: gt`Archive this channel for everyone?`,
                  message: gt`Restoring a channel requires an updated relay.`,
                  confirmText: gt`Archive`,
                  destructive: true,
                  onConfirm: () => void run({ _tag: "archiveChannel", groupId }),
                })
          }
        />
      ) : null}
      {orgAdmin && allowed && on("emoji") ? (
        editing ? (
          <>
            <EmojiPicker admin environmentId={environmentId} catalog={catalog} />
            <Button label={gt`Done`} onPress={() => setEditing(false)} />
          </>
        ) : (
          <Button label={gt`Manage custom emoji`} onPress={() => setEditing(true)} />
        )
      ) : null}
      {hooks && on("webhooks") ? (
        <Webhooks
          environmentId={environmentId}
          groupId={groupId}
          canCreate={member && !archived && !channel.webhookRestriction}
        />
      ) : null}
    </>
  );
}

function Webhooks({
  environmentId,
  groupId,
  canCreate,
}: {
  environmentId: EnvironmentId;
  groupId: string;
  canCreate: boolean;
}) {
  const gt = useGT();
  const [result, setResult] = useState<PingWebhookResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(10);
  const act = useAtomCommand(relay.pingWebhooks, { reportFailure: false });
  const run = async (input: PingWebhookInput) => {
    setBusy(true);
    const response = await act({ environmentId, input });
    setBusy(false);
    if (response._tag === "Success") setResult(response.value);
    else
      Dialog.alert(
        gt`Couldn't manage webhooks.`,
        chatFailure(response, gt`Try again.`) ?? undefined,
      );
  };
  if (!result)
    return (
      <Button
        label={gt`Manage incoming webhooks`}
        loading={busy}
        onPress={() => void run({ _tag: "list", groupId })}
      />
    );
  return (
    <View className="gap-2">
      <Text className="font-t3-medium">{gt`Webhooks on this computer`}</Text>
      <Text>{gt`Anyone with the URL can post here through your account. This computer and its tunnel must be on.`}</Text>
      {result.hookUrl ? (
        <>
          <Text>{gt`Copy this secret URL now. It won't be shown again.`}</Text>
          <Text selectable>{result.hookUrl}</Text>
        </>
      ) : null}
      {result.hooks.slice(0, limit).map((h) => (
        <View key={h.id} className="flex-row items-center">
          <Text className="flex-1">
            {h.id.slice(-8)} ·{" "}
            {h.lastUsed === null
              ? gt`Never used`
              : gt`Last used ${{ time: new Date(h.lastUsed).toLocaleString() }}`}
          </Text>
          <Button
            size="compact"
            disabled={busy}
            label={gt`Revoke`}
            onPress={() => void run({ _tag: "revoke", groupId, id: h.id })}
          />
        </View>
      ))}
      {result.hooks.length > limit ? (
        <Button label={gt`Show more`} onPress={() => setLimit(limit + 10)} />
      ) : null}
      {canCreate ? (
        <Button
          label={gt`Create webhook`}
          disabled={busy}
          onPress={() => void run({ _tag: "create", groupId })}
        />
      ) : null}
      <Button label={gt`Done`} disabled={busy} onPress={() => setResult(null)} />
    </View>
  );
}
