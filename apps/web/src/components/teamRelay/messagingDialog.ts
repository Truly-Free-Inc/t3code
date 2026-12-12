import { useSyncExternalStore } from "react";

/** Messaging's dialogs, opened from the sidebar's conversation list or the page itself. */
export type MessagingDialog = "search" | "create" | "browse" | "dm" | null;

let current: MessagingDialog = null;
const listeners = new Set<() => void>();

export function openMessagingDialog(next: MessagingDialog) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMessagingDialog(): MessagingDialog {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
