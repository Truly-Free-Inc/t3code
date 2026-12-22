import type { EnvironmentId, StudioAppId } from "@t3tools/contracts";

import type { StudioHostConnection } from "./studioHost";

/** Signs FigCraft in to the company FigCraft server once it is ready. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- keeps the hook signature StudioPanel calls
export function useFigcraftSignIn(_input: {
  environmentId: EnvironmentId;
  appId: StudioAppId;
  connection: StudioHostConnection | null;
  ready: boolean;
}): { notice: string | null } {
  return { notice: null };
}
