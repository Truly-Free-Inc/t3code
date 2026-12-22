import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type ScopedThreadRef, studioAppForPath } from "@t3tools/contracts";

import { useRightPanelStore } from "~/rightPanelStore";

import { useStudioStore } from "./studioStore";

/** Opens a workspace file in the Studio app that edits it; `false` when no app takes the file. */
export function openWorkspaceFileInStudio(input: {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
}): boolean {
  const app = studioAppForPath(input.relativePath);
  if (app === null) return false;
  useStudioStore.getState().openDocument(scopedThreadKey(input.threadRef), app.id, {
    environmentId: input.environmentId,
    cwd: input.cwd,
    relativePath: input.relativePath,
  });
  useRightPanelStore.getState().open(input.threadRef, "studio");
  return true;
}
