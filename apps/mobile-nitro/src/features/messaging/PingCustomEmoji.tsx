import { useAtomValue } from "@effect/atom-react";
import { pingEmojiIn } from "@t3tools/client-runtime/state/ping-emoji";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PING_EMOJI_BYTES,
  PingEmojiMime,
  PingEmojiName,
  type PingEmoji,
} from "@t3tools/contracts/pingAdmin";
import { T3UIKit } from "app-t3uikit";
import * as Base64 from "effect/encoding/Base64";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { RemoteImage } from "../../ui/RemoteImage.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

const MAX_CACHED_EMOJI = 200;
const emojiDataUrlCache = new Map<string, string | null>();
const emojiInFlight = new Map<string, Promise<string | null>>();

const validEmojiName = Schema.is(PingEmojiName);
const validEmojiMime = Schema.is(PingEmojiMime);

let uiKit: T3UIKit | undefined;
const getUiKit = () => (uiKit ??= new T3UIKit());

/** Downloads and caches verified Blossom custom emoji bytes as a `data:` URI for `RemoteImage`. */
async function loadCustomEmojiDataUrl(
  environmentId: EnvironmentId,
  emoji: PingEmoji,
): Promise<string | null> {
  const key = `${environmentId}:${emoji.sha256}`;
  if (emojiDataUrlCache.has(key)) return emojiDataUrlCache.get(key) ?? null;
  const pending = emojiInFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "download", sha256: emoji.sha256 } },
      { reportFailure: false },
    );
    if (result._tag !== "Success" || !result.value.file) {
      return null;
    }
    const { mime, dataBase64 } = result.value.file;
    const dataUrl = `data:${mime || emoji.mime};base64,${dataBase64}`;
    if (emojiDataUrlCache.size >= MAX_CACHED_EMOJI) {
      const oldest = emojiDataUrlCache.keys().next().value;
      if (oldest !== undefined) emojiDataUrlCache.delete(oldest);
    }
    emojiDataUrlCache.set(key, dataUrl);
    return dataUrl;
  })().finally(() => {
    emojiInFlight.delete(key);
  });

  emojiInFlight.set(key, task);
  return task;
}

/** Resolves a custom emoji `:shortcode:` to its verified data URL, or null if not custom/loaded. */
export function useCustomEmojiDataUrl(
  environmentId: EnvironmentId,
  emoji: PingEmoji | undefined,
): string | null {
  const cacheKey = emoji ? `${environmentId}:${emoji.sha256}` : null;
  const cached = cacheKey ? (emojiDataUrlCache.get(cacheKey) ?? null) : null;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly url: string | null;
  } | null>(null);

  useEffect(() => {
    if (!emoji || !cacheKey || emojiDataUrlCache.has(cacheKey)) return;
    let live = true;
    void loadCustomEmojiDataUrl(environmentId, emoji).then((url) => {
      if (live) setLoaded({ key: cacheKey, url });
    });
    return () => {
      live = false;
    };
  }, [cacheKey, environmentId, emoji]);

  if (cacheKey === null) return null;
  return cached ?? (loaded?.key === cacheKey ? loaded.url : null);
}

/** Renders a standard Unicode emoji or a verified org custom emoji image. */
export function PingEmojiGlyphView(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly catalog: ReadonlyMap<string, PingEmoji>;
  readonly size?: number;
}) {
  const theme = useTheme();
  const shortcode = /^:([a-z0-9_+-]{2,32}):$/.exec(props.text)?.[1];
  const item = shortcode ? props.catalog.get(shortcode) : undefined;
  const dataUrl = useCustomEmojiDataUrl(props.environmentId, item);
  const size = props.size ?? 18;

  if (item && dataUrl) {
    return <RemoteImage url={dataUrl} size={size} cornerRadius={4} />;
  }
  return (
    <Text fontSize={Math.max(13, size - 2)} color={theme.foreground}>
      {props.text}
    </Text>
  );
}

/**
 * Renders verified custom emoji images referenced as `:shortcode:` in a message body
 * (since Nitro's native markdown view does not inline custom image spans inside text).
 */
export function PingMessageCustomEmojiRow(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly catalog: ReadonlyMap<string, PingEmoji>;
}) {
  const found = pingEmojiIn(props.text, props.catalog);
  if (found.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {found.map((item) => (
        <PingEmojiGlyphView
          key={item.name}
          environmentId={props.environmentId}
          text={`:${item.name}:`}
          catalog={props.catalog}
          size={24}
        />
      ))}
    </View>
  );
}

/** Org admin custom emoji catalog editor (flag `emoji`). */
export function PingEmojiAdminPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const { environmentId, onClose } = props;
  const m = useMessages();
  const theme = useTheme();
  const overviewResult = useAtomValue(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
  );
  const overview = AsyncResult.getOrElse(overviewResult, () => null);
  const emoji = overview?.emoji ?? [];
  const catalog = new Map(emoji.map((item) => [item.name, item]));

  const [name, setName] = useState("");
  const [picked, setPicked] = useState<{
    readonly name: string;
    readonly mime: (typeof PingEmojiMime.literals)[number];
    readonly dataBase64: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  const normalized = name.trim().toLowerCase();
  const matches = emoji.filter((item) => item.name.includes(normalized));
  const replacing = emoji.some((item) => item.name === normalized);

  const pickImage = async (source: "media" | "document") => {
    setFailure(null);
    const options = {
      selectionLimit: 1,
      includeVideos: false,
      maxImageBytes: PING_EMOJI_BYTES,
      maxImageEdge: 256,
      imageMimeTypes: [...PingEmojiMime.literals],
      maxVideoBytes: PING_EMOJI_BYTES,
      shutterLabel: m(msg("Take photo")),
      recordingLabel: m(msg("Recording")),
      startVideoLabel: m(msg("Start recording")),
      stopVideoLabel: m(msg("Stop recording")),
    };
    const result =
      source === "media"
        ? await getUiKit().pickMedia(options)
        : await getUiKit().pickDocuments(options);
    const file = result.attachments[0];
    if (!file) return;
    try {
      const bytes = await t3Platform().readCacheFileBytes(file.path);
      if (bytes.byteLength > PING_EMOJI_BYTES || !validEmojiMime(file.mimeType)) {
        setFailure(m(msg("Choose a PNG, JPEG, WebP or GIF of at most 256 KiB.")));
        return;
      }
      setPicked({
        name: file.name,
        mime: file.mimeType,
        dataBase64: Base64.encode(new Uint8Array(bytes)),
      });
    } catch {
      setFailure(m(msg("Could not read this image.")));
    } finally {
      void t3Platform()
        .removeCacheFiles(file.path)
        .catch(() => undefined);
    }
  };

  const saveEmoji = async () => {
    if (!picked || !validEmojiName(normalized)) return;
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      {
        environmentId,
        input: {
          _tag: "setEmoji",
          name: normalized,
          image: { mime: picked.mime, dataBase64: picked.dataBase64 },
        },
      },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success") {
      setName("");
      setPicked(null);
      showBriefToast(m(msg("Emoji saved")));
      return;
    }
    setFailure(
      teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not save emoji.")),
    );
  };

  const removeEmoji = async (shortcode: string) => {
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "setEmoji", name: shortcode, image: null } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      setFailure(
        teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("Could not remove emoji.")),
      );
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Custom emoji")) }}
        actions={{
          items: [{ id: "done", title: m(msg("Done")), systemImage: "checkmark" }],
          onSelect: onClose,
        }}
      />
      <ScrollPage gap={14} paddingTop={12} paddingBottom={24} paddingHorizontal={16}>
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {m(
            msg(
              "Use 2–32 lowercase letters, numbers, plus signs, hyphens or underscores. Choose a PNG, JPEG, WebP or GIF of at most 256 KiB.",
            ),
          )}
        </Text>
        <TextInput
          defaultValue={name}
          placeholder={m(msg("Shortcode"))}
          onTextChanged={(change) => setName(change.text)}
          layout={{ minHeight: 38 }}
        />
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <Button
            compact
            label={m(msg("Choose photo"))}
            disabled={busy}
            onPress={() => void pickImage("media")}
          />
          <Button
            compact
            label={m(msg("Choose file"))}
            disabled={busy}
            onPress={() => void pickImage("document")}
          />
          <Button
            compact
            tone="primary"
            label={replacing ? m(msg("Replace emoji")) : m(msg("Add emoji"))}
            disabled={busy || !validEmojiName(normalized) || picked === null}
            onPress={() => void saveEmoji()}
          />
        </View>
        {picked ? (
          <Text fontSize={12} color={theme.secondary}>
            {m(msg`Selected: ${{ name: picked.name }}`)}
          </Text>
        ) : null}
        {failure ? (
          <Text fontSize={13} color={theme.danger} numberOfLines={0}>
            {failure}
          </Text>
        ) : null}

        {matches.length === 0 ? (
          <Text fontSize={14} color={theme.muted}>
            {m(msg("No custom emoji yet."))}
          </Text>
        ) : (
          <GroupedSection>
            {matches.slice(0, limit).map((item) => (
              <View
                key={item.name}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 12,
                  gap: 10,
                }}
              >
                <PingEmojiGlyphView
                  environmentId={environmentId}
                  text={`:${item.name}:`}
                  catalog={catalog}
                  size={28}
                />
                <Text fontSize={15} color={theme.foreground} layout={{ flex: 1 }}>
                  {`:${item.name}:`}
                </Text>
                <Button
                  compact
                  label={m(msg("Replace"))}
                  disabled={busy}
                  onPress={() => setName(item.name)}
                />
                <Button
                  compact
                  label={m(msg("Remove"))}
                  disabled={busy}
                  onPress={() => void removeEmoji(item.name)}
                />
              </View>
            ))}
          </GroupedSection>
        )}
        {limit < matches.length ? (
          <Button
            compact
            label={m(msg("Show more emoji"))}
            onPress={() => setLimit((count) => count + 50)}
          />
        ) : null}
      </ScrollPage>
    </View>
  );
}
