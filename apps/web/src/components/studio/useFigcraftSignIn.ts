import {
  studioApp,
  studioAppSignsIn,
  type EnvironmentId,
  type StudioAppId,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { fetchFigcraftSession } from "./figcraftSessionClient";
import { startFigcraftSignIn } from "./figcraftSignIn.logic";
import type { StudioHostConnection } from "./studioHost";

/** Signs the company FigCraft build in to the company FigCraft server once the app is ready. */
export function useFigcraftSignIn(input: {
  environmentId: EnvironmentId;
  appId: StudioAppId;
  connection: StudioHostConnection | null;
  ready: boolean;
}): { notice: string | null } {
  const { environmentId, appId, connection, ready } = input;
  const [notice, setNotice] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints tokens over RPC and posts them into the app frame on a timer
  useEffect(() => {
    if (!studioAppSignsIn(studioApp(appId)) || !connection || !ready) return;
    const stop = startFigcraftSignIn({
      fetchSession: () => fetchFigcraftSession(environmentId),
      signIn: connection.signIn,
      onNotice: setNotice,
    });
    return () => {
      stop();
      setNotice(null);
    };
  }, [appId, connection, environmentId, ready]);

  return { notice };
}
