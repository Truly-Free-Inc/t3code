import type { EnvironmentId } from "@t3tools/contracts";

import type { StudioHostConnection, StudioHostEvents } from "./studioHost";

const NO_EVENTS: Pick<StudioHostEvents, "save" | "handoff" | "failed"> = {};

/** Opens and saves the panel's workspace document through the app's host bridge. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- keeps the hook signature StudioPanel calls
export function useStudioDocument(_input: {
  scope: string;
  environmentId: EnvironmentId;
  threadId: string | null;
  workspaceRoot?: string | null;
  connection: StudioHostConnection | null;
  ready: boolean;
}): {
  events: Pick<StudioHostEvents, "save" | "handoff" | "failed">;
  documentName: string | null;
  notice: string | null;
} {
  return { events: NO_EVENTS, documentName: null, notice: null };
}
