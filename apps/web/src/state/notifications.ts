import type { NotificationUpdate } from "@t3tools/contracts/notifications";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createNotifications } from "@t3tools/client-runtime/state/notifications";
import { create } from "zustand";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
export const notifications = createNotifications(
  connectionAtomRuntime,
  environmentSummaries.connectedEnvironmentIdsAtom,
);
export const useNotificationCenter = create(() => ({ open: false }));
export const setNotificationCenter = (open: boolean) => useNotificationCenter.setState({ open });

export function recordNotification(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  input: Omit<Extract<NotificationUpdate, { action: "record" }>, "action">,
) {
  if (!registry.get(notifications.update.permissionAtom(environmentId))) return;
  void runAtomCommand(
    registry,
    notifications.update,
    { environmentId, input: { ...input, title: input.title.slice(0, 512), action: "record" } },
    { reportFailure: false },
  );
}
