import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import { messagePreviewLinks, pingLinkHost } from "@t3tools/client-runtime/state/ping-content";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingLinkPreviewImageResult } from "@t3tools/contracts/pingContent";
import type { TeamRelayChatMessage, TeamRelayConversation } from "@t3tools/contracts/teamRelayChat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RemoteImage } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast, usePingServerConfig } from "./pingSidebarStorage.ts";

const NO_IMAGE = Atom.make(AsyncResult.initial<PingLinkPreviewImageResult, never>(false));
const DISABLED_ATOM = Atom.make(false);

export interface NitroLinkPreviewSource {
  readonly environmentId: EnvironmentId;
  readonly conversation: TeamRelayConversation;
  readonly onHide: ((message: TeamRelayChatMessage, hidden: boolean) => void) | undefined;
}

/**
 * Link preview source for a Ping conversation, or undefined when the flag is off, the user turned
 * off `messagingLinkPreviews`, or the conversation is confidential.
 */
export function useNitroPingLinkPreviews(
  environmentId: EnvironmentId,
  conversation: TeamRelayConversation,
): NitroLinkPreviewSource | undefined {
  const m = useMessages();
  const config = usePingServerConfig(environmentId);
  const enabled =
    conversation._tag === "group" &&
    isPingFeatureOn(config, "linkPreviews") &&
    config?.settings.messagingLinkPreviews !== false;
  const canHide = useAtomValue(
    enabled
      ? teamRelayEnvironment.hidePingLinkPreviews.permissionAtom(environmentId)
      : DISABLED_ATOM,
  );
  if (!enabled) return undefined;
  const { groupId } = conversation;
  return {
    environmentId,
    conversation,
    onHide: canHide
      ? (message, hidden) => {
          void runAtomCommand(
            appAtomRegistry,
            teamRelayEnvironment.hidePingLinkPreviews,
            { environmentId, input: { groupId, eventId: message.id, hidden } },
            { reportFailure: false },
          ).then((result) => {
            if (result._tag === "Success") return;
            showBriefToast(
              teamRelayFailure(squashAtomCommandFailure(result)) ??
                (hidden
                  ? m(msg("Could not hide the link previews."))
                  : m(msg("Could not show the link previews."))),
            );
          });
        }
      : undefined,
  };
}

/** Renders server-fetched link preview cards under a Ping message (at most 3 links). */
export function PingLinkPreviewsView(props: {
  readonly message: TeamRelayChatMessage;
  readonly canHide: boolean;
  readonly source: NitroLinkPreviewSource;
}) {
  const links = props.message.linkPreviewsHidden ? [] : messagePreviewLinks(props.message);
  if (links.length === 0) return null;
  const onHide = props.canHide ? props.source.onHide : undefined;
  return (
    <View layout={{ gap: 6, paddingTop: 2 }}>
      {links.map((url) => (
        <LinkPreviewCard
          key={url}
          url={url}
          message={props.message}
          source={props.source}
          onHide={onHide ? () => onHide(props.message, true) : undefined}
        />
      ))}
    </View>
  );
}

function LinkPreviewCard(props: {
  readonly url: string;
  readonly message: TeamRelayChatMessage;
  readonly source: NitroLinkPreviewSource;
  readonly onHide: (() => void) | undefined;
}) {
  const { url, message, source, onHide } = props;
  const m = useMessages();
  const theme = useTheme();
  const target = {
    environmentId: source.environmentId,
    input: { conversation: source.conversation, eventId: message.id, url },
  };
  const previewResult = useAtomValue(teamRelayEnvironment.pingLinkPreview(target));
  const preview = AsyncResult.getOrElse(previewResult, () => null)?.preview ?? null;
  const imageResult = useAtomValue(
    preview?.hasImage ? teamRelayEnvironment.pingLinkPreviewImage(target) : NO_IMAGE,
  );
  const image = AsyncResult.getOrElse(imageResult, () => null)?.image ?? null;

  if (!preview) return null;
  const host = pingLinkHost(url);
  const siteLine =
    preview.siteName && preview.siteName.toLowerCase() !== host.toLowerCase()
      ? `${preview.siteName} · ${host}`
      : host;

  return (
    <View
      layout={{ flexDirection: "row", alignItems: "flex-start", padding: 10, gap: 10 }}
      style={{ background: theme.groupedCard, cornerRadius: 10 }}
    >
      <Pressable onPress={() => openUrl(url)} layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={11} color={theme.muted} numberOfLines={1}>
          {siteLine}
        </Text>
        <Text fontSize={14} fontWeight="semibold" color={theme.primary} numberOfLines={2}>
          {preview.title ?? host}
        </Text>
        {preview.description ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
            {preview.description}
          </Text>
        ) : null}
      </Pressable>
      {image ? (
        <RemoteImage
          url={`data:${image.mime};base64,${image.dataBase64}`}
          size={56}
          cornerRadius={8}
        />
      ) : null}
      {onHide ? (
        <Pressable
          accessibilityTitle={m(msg("Hide link previews for everyone"))}
          onPress={onHide}
          layout={{ padding: 4 }}
        >
          <Icon name="xmark" size={13} color={theme.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}
