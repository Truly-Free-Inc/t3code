import type { EnvironmentId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { visibleCommsTabs } from "./comms.logic";

/** The relay status and the Comms tabs it allows, for the server that talks to the relay. */
export function useCommsTabs(environmentId: EnvironmentId | null) {
  const messages = useMessages();
  const { environments } = useEnvironments();
  const botsEnabled =
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.settings.botsEnabled === true;
  const status = useEnvironmentQuery(
    environmentId === null ? null : teamRelayEnvironment.status({ environmentId, input: {} }),
    messages,
  ).data;
  return { status, tabs: environmentId === null ? [] : visibleCommsTabs({ botsEnabled, status }) };
}
