import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, StudioAppId } from "@t3tools/contracts";

import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { useStudioStore } from "./studioStore";

/** Studio's Labs setting for a thread's environment, read outside React (shortcuts). */
export function isStudioEnabledForThread(threadRef: ScopedThreadRef): boolean {
  return (
    appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(threadRef.environmentId)
      ?.settings.studioEnabled === true
  );
}

/** Opens the Studio surface beside a thread, first switching it to `appId` when given. */
export function openStudioForThread(threadRef: ScopedThreadRef, appId?: StudioAppId): void {
  if (appId !== undefined) useStudioStore.getState().selectApp(scopedThreadKey(threadRef), appId);
  useRightPanelStore.getState().open(threadRef, "studio");
}
