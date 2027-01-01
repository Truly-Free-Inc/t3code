import { create } from "zustand";
import { readAloudText } from "@t3tools/shared/read-aloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "../../rightPanelStore";

export const useVoiceScripts = create<Record<string, string>>(() => ({}));
export function openVoiceScript(ref: ScopedThreadRef, markdown: string) {
  const key = scopedThreadKey(ref);
  const previous = useVoiceScripts.getState()[key];
  const prose = readAloudText(markdown, true);
  useVoiceScripts.setState({ [key]: previous ? [previous, prose].join("\n\n") : prose });
  useRightPanelStore.getState().open(ref, "voiceStudio");
}
