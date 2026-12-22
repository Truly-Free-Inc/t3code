import type { StudioHostStatus } from "@t3tools/contracts";

import type { StudioHostConnection } from "./studioHost";

/**
 * The Studio apps mounted in this window, by store scope (a tab's, or STUDIO_WINDOW_SCOPE).
 * StudioPanel registers its live connection and status here; the agent-control host reads it to
 * run requests and to report what this window shows.
 */
export interface StudioConnectionEntry {
  readonly connection: StudioHostConnection;
  readonly status: StudioHostStatus;
  /** False while the app may still start its page API, so `status.api` false isn't final yet. */
  readonly apiSettled?: boolean;
}

const entries = new Map<string, StudioConnectionEntry>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/** Sets or replaces a scope's entry; returns the unregister function. */
export function registerStudioConnection(scope: string, entry: StudioConnectionEntry): () => void {
  entries.set(scope, entry);
  notify();
  return () => {
    if (entries.get(scope) === entry) {
      entries.delete(scope);
      notify();
    }
  };
}

export function studioConnection(scope: string): StudioConnectionEntry | undefined {
  return entries.get(scope);
}

export function studioConnections(): ReadonlyMap<string, StudioConnectionEntry> {
  return entries;
}

export function subscribeStudioConnections(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// A reload loses what an app has not saved. Not on desktop, where a prevented unload keeps the
// window open without a word.
if (typeof window !== "undefined" && window.desktopBridge === undefined) {
  window.addEventListener?.("beforeunload", (event) => {
    if ([...entries.values()].some((entry) => entry.status.dirty)) event.preventDefault();
  });
}
