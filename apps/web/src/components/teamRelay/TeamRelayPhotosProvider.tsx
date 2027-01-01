import { messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { ReactNode } from "react";

import { TeamRelayPhotosContext } from "./TeamRelayAvatar";
import { usePingCards } from "./usePingSidebar";

/** Each independent Ping root observes the same batched cards query for its environment. */
export function TeamRelayPhotosProvider({
  environmentId,
  overview,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview | null;
  readonly children: ReactNode;
}) {
  const { data } = usePingCards(environmentId, overview);
  const avatars = messageAvatars(
    overview?.people ?? [],
    data?.source === "trusphere" ? data.cards : undefined,
  );
  return (
    <TeamRelayPhotosContext value={(key) => avatars(key).picture}>
      {children}
    </TeamRelayPhotosContext>
  );
}
