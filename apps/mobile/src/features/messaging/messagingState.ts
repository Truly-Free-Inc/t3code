import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import type { PingFeature } from "@t3tools/contracts/pingFeatures";
import type { PingStateUpdate } from "@t3tools/contracts/pingState";
import { useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import {
  createTeamRelayEnvironmentAtoms,
  isTeamRelayError,
  teamRelayFailure,
} from "@t3tools/client-runtime/state/team-relay";
import {
  squashAtomCommandFailure,
  isEnvironmentRpcUnavailable,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { cardKeys } from "@t3tools/client-runtime/state/team-relay-people";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatPerson } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";

export const teamRelayEnvironment = createTeamRelayEnvironmentAtoms(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

/**
 * The environment whose server talks to the relay for this phone: the first connected one with
 * a relay URL, as on web. Chat goes through that server's own key.
 */
export const messagingEnvironmentIdAtom = Atom.make<EnvironmentId | null>((get) => {
  const connectedIds = get(connectedEnvironmentIdsAtom);
  const configs = get(environmentServerConfigsAtom);
  for (const environmentId of connectedIds) {
    if ((configs.get(environmentId)?.settings.teamRelayUrl?.trim() ?? "") !== "") {
      return environmentId;
    }
  }
  return null;
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:messaging-environment-id"));

/** True when at least one connected machine has Messaging configured. */
export const hasMessagingAccessAtom = Atom.map(
  messagingEnvironmentIdAtom,
  (environmentId) => environmentId !== null,
).pipe(Atom.keepAlive, Atom.withLabel("mobile:has-messaging-access"));

export function useMessagingEnvironmentId(): EnvironmentId | null {
  return useAtomValue(messagingEnvironmentIdAtom);
}

export function useHasMessagingAccess(): boolean {
  return useAtomValue(hasMessagingAccessAtom);
}

/** The relay's own words for a failed command, or `fallback`. */
export function chatFailure(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  return result._tag === "Failure"
    ? (teamRelayFailure(squashAtomCommandFailure(result)) ?? fallback)
    : null;
}

/** TruSphere cards (photos) for these people; none when the server has no TruSphere data. */
export function useTruSphereCards(
  environmentId: EnvironmentId,
  people: ReadonlyArray<TeamRelayChatPerson> | undefined,
) {
  const pubkeys = cardKeys(people ?? []);
  const cards = useEnvironmentQuery(
    pubkeys.length === 0
      ? null
      : teamRelayEnvironment.personCards({ environmentId, input: { pubkeys } }),
  );
  return cards.data?.source === "trusphere" ? cards.data.cards : undefined;
}

export function usePingFeatures(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return (feature: PingFeature) => isPingFeatureOn(config, feature);
}

export function usePingUpdate(environmentId: EnvironmentId) {
  const write = usePingWrite(environmentId);
  return async (input: PingStateUpdate, retry = false) => {
    const result = await write(input, retry);
    return typeof result === "string" ? result : ("saved" as const);
  };
}
export function usePingWrite(environmentId: EnvironmentId) {
  const gt = useGT();
  const update = useAtomCommand(teamRelayEnvironment.updatePingState, { reportFailure: false });
  return async (input: PingStateUpdate, retry = false, background = false) => {
    const result = await update({ environmentId, input });
    if (result._tag === "Success") return result.value;
    const error = squashAtomCommandFailure(result);
    if (
      (input.import || background) &&
      (isEnvironmentRpcUnavailable(error) ||
        (isTeamRelayError(error) && error.reason === "unreachable"))
    )
      return "failed" as const;
    if (retry && isTeamRelayError(error) && error.reason === "conflict") return "conflict" as const;
    Dialog.alert(
      gt`Couldn't save your changes`,
      teamRelayFailure(error) ?? gt`Try again in a moment.`,
    );
    return "failed" as const;
  };
}
