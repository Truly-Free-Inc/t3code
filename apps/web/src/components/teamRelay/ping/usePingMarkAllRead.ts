import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { toastManager } from "../../ui/toast";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";

/** Marks every channel and direct message read. Only while the `shortcuts` flag is on. */
export function usePingMarkAllRead(environmentId: EnvironmentId) {
  const gt = useGT();
  const act = useAtomCommand(teamRelayEnvironment.chatAction, {
    label: "Messaging",
    reportFailure: false,
  });
  return () =>
    void act({ environmentId, input: { _tag: "markAllRead" } }).then((result) => {
      if (result._tag !== "Success")
        toastManager.add({
          type: "error",
          title: gt`Couldn't mark everything read`,
          description: teamRelayFailure(squashAtomCommandFailure(result)) ?? undefined,
        });
    });
}
