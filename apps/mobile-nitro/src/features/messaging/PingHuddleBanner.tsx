import { useAtomValue } from "@effect/atom-react";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingHuddle } from "@t3tools/contracts/pingHuddle";
import type { TeamRelayChatPerson } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { usePingFeature } from "./pingSidebarStorage.ts";

const NO_HUDDLE = Atom.make((): PingHuddle | null => null);

/** Distinct display names of people currently in a huddle (deduplicating multi-device sessions). */
export function huddleParticipantNames(
  huddle: PingHuddle | null,
  people: ReadonlyArray<TeamRelayChatPerson>,
): ReadonlyArray<string> {
  if (!huddle) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const participant of huddle.participants) {
    if (seen.has(participant.pubkey)) continue;
    seen.add(participant.pubkey);
    names.push(displayName(participant.pubkey, people));
  }
  return names;
}

/** Compact huddle badge on an inbox conversation row while people are huddling there. */
export function PingHuddleRowBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
}) {
  const enabled = usePingFeature(props.environmentId, "huddles");
  const huddle = useAtomValue(
    enabled ? teamRelayEnvironment.huddleIn(props.environmentId, props.groupId) : NO_HUDDLE,
  );
  const theme = useTheme();
  if (!enabled || !huddle || huddle.participants.length === 0) return null;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 6,
        paddingVertical: 2,
      }}
      style={{ background: theme.subtle, cornerRadius: 10 }}
    >
      <Icon name="headphones" size={12} color={theme.primary} />
      <Text fontSize={11} fontWeight="semibold" color={theme.primary}>
        {String(huddle.participants.length)}
      </Text>
    </View>
  );
}

/**
 * Conversation header banner showing who is in a huddle and explaining that it can be joined on
 * desktop or web (native mobile WebRTC is not available in this app yet).
 */
export function PingHuddleHeaderBanner(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const enabled = usePingFeature(props.environmentId, "huddles");
  const huddle = useAtomValue(
    enabled ? teamRelayEnvironment.huddleIn(props.environmentId, props.groupId) : NO_HUDDLE,
  );
  if (!enabled || !huddle || huddle.participants.length === 0) return null;
  const names = huddleParticipantNames(huddle, props.people).join(", ");
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 8,
      }}
      style={{ background: theme.groupedCard }}
    >
      <Icon name="headphones" size={16} color={theme.primary} />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={13} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
          {m(msg`In a huddle: ${{ names }}`)}
        </Text>
        <Text fontSize={12} color={theme.muted} numberOfLines={0}>
          {m(msg("Join this huddle on desktop or web."))}
        </Text>
      </View>
    </View>
  );
}
