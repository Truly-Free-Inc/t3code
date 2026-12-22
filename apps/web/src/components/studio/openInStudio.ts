import { type EnvironmentId, type ScopedThreadRef, studioAppForPath } from "@t3tools/contracts";

import { openStudioTab } from "./studioTabs";

/** Opens a workspace file in the Studio app that edits it; `false` when no app takes the file. */
export function openWorkspaceFileInStudio(input: {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
}): boolean {
  const app = studioAppForPath(input.relativePath);
  if (app === null) return false;
  void openStudioTab(input.threadRef, {
    appId: app.id,
    document: {
      environmentId: input.environmentId,
      cwd: input.cwd,
      relativePath: input.relativePath,
    },
  });
  return true;
}
