import { create } from "zustand";
import { readAloudText } from "@t3tools/shared/read-aloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rightPanelHostRef } from "~/rightPanelStore";
import { openVoiceStudio } from "../studio/openInStudio";

export const useVoiceScripts = create<Record<string, { text: string; fromMessage?: boolean }>>(
  () => ({}),
);
export async function openVoiceScript(ref: ScopedThreadRef, markdown: string) {
  const host = rightPanelHostRef(ref);
  if (!(await openVoiceStudio(host))) return;
  const key = scopedThreadKey(host);
  const previous = useVoiceScripts.getState()[key]?.text;
  const prose = readAloudText(markdown, true);
  useVoiceScripts.setState({
    [key]: { text: previous ? [previous, prose].join("\n\n") : prose, fromMessage: true },
  });
}
