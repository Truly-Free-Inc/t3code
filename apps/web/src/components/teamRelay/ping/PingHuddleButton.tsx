import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatChannel, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { useGT } from "gt-react";
import { HeadphonesIcon } from "lucide-react";

import { useServerConfigs } from "~/state/entities";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { TeamRelayAvatarStack } from "../TeamRelayAvatar";
import { useTeamRelayChatEnvironmentId } from "../teamRelayAvailability";
import { displayName } from "../teamRelayChat.logic";
import { huddleCall, useHuddle } from "./pingHuddleClient";

interface HuddleButtonProps {
  readonly channel: TeamRelayChatChannel | undefined;
  readonly people: TeamRelayChatOverview["people"];
}

/** Starts, joins or leaves this conversation's huddle, and shows who is in it. */
export function PingHuddleButton({ channel, people }: HuddleButtonProps) {
  const environmentId = useTeamRelayChatEnvironmentId();
  const configs = useServerConfigs();
  if (!channel?.member || channel.archived === true || channel.kind === "t3_thread") return null;
  if (environmentId === null || !isPingFeatureOn(configs.get(environmentId), "huddles"))
    return null;
  return <HuddleButton environmentId={environmentId} channel={channel} people={people} />;
}

function HuddleButton({
  environmentId,
  channel: { groupId },
  people,
}: {
  readonly environmentId: EnvironmentId;
  readonly channel: TeamRelayChatChannel;
  readonly people: TeamRelayChatOverview["people"];
}) {
  const gt = useGT();
  const { call } = useHuddle();
  const running = useAtomValue(teamRelayEnvironment.huddleIn(environmentId, groupId));
  const mayJoin = useAtomValue(teamRelayEnvironment.huddleAction.permissionAtom(environmentId));
  const isIn = call?.groupId === groupId && call.environmentId === environmentId;
  if (!mayJoin) return null;
  if (!running && !isIn)
    return (
      <SharedTooltipTrigger
        label={gt`Start a huddle`}
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Start a huddle`}
            onClick={() => void huddleCall.join({ environmentId, groupId, huddle: null })}
          />
        }
      >
        <HeadphonesIcon />
      </SharedTooltipTrigger>
    );
  const pubkeys = running?.participants.map(({ pubkey }) => pubkey) ?? [];
  const names = pubkeys.map((pubkey) => displayName(pubkey, people)).join(", ");
  // Nobody is listed yet while this person's own join is on its way.
  const leave = names ? gt`Leave the huddle with ${{ names }}` : gt`Leave the huddle`;
  return (
    <SharedTooltipTrigger
      label={names || leave}
      render={
        <Button
          size="sm"
          variant={isIn ? "secondary" : "outline"}
          aria-label={isIn ? leave : gt`Join the huddle with ${{ names }}`}
          onClick={() =>
            isIn
              ? huddleCall.leave()
              : void huddleCall.join({ environmentId, groupId, huddle: running?.huddle ?? null })
          }
        />
      }
    >
      <HeadphonesIcon />
      <TeamRelayAvatarStack pubkeys={pubkeys} people={people} size={20} />
      {isIn ? gt`Leave` : gt`Join`}
    </SharedTooltipTrigger>
  );
}
