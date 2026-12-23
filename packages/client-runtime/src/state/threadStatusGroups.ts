import type { ThreadListStatus } from "./threadStatus.ts";

export const THREAD_STATUS_GROUPS = ["needsYou", "working", "failed", "ready"] as const;
export type ThreadStatusGroup = (typeof THREAD_STATUS_GROUPS)[number];

/** The question a person scans a thread list with: does it need me, is it busy, did it break? */
export function threadStatusGroup(status: ThreadListStatus): ThreadStatusGroup {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "needsYou";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    case "failed":
    case "limited":
      return "failed";
    case "connecting":
    case "reconnecting":
    case "offline":
    case "ready":
      return "ready";
  }
}
