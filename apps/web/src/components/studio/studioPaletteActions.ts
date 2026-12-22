import type { ScopedThreadRef, StudioAppId } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { openStudioTab } from "./studioTabs";

/** Studio's Labs setting for a thread's environment, read outside React (shortcuts). */
export function isStudioEnabledForThread(threadRef: ScopedThreadRef): boolean {
  return (
    appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(threadRef.environmentId)
      ?.settings.studioEnabled === true
  );
}

/** Shows a Studio tab beside a thread, switched to `appId` when given; see `openStudioTab`. */
export function openStudioForThread(threadRef: ScopedThreadRef, appId?: StudioAppId): void {
  void openStudioTab(threadRef, appId === undefined ? {} : { appId });
}
