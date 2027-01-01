import { createNotifications } from "@t3tools/client-runtime/state/notifications";
import { connectionAtomRuntime } from "../connection/runtime";
import { connectedEnvironmentIdsAtom } from "./presentation";
export const inbox = createNotifications(connectionAtomRuntime, connectedEnvironmentIdsAtom);
