import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateEntries } from "@t3tools/contracts/pingState";
import * as Schema from "effect/Schema";
import { File, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { getMessages, msg } from "gt-react-native";
import { Platform } from "react-native";
import { phoneAlarmPlan } from "@t3tools/client-runtime/state/ping-mobile-messages";
import { readMessagingPrefs } from "./messagingPrefsStore";

const decodeAlarms = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.Number]))),
);
export const pendingAlarms = (scope: string) =>
  new File(Paths.document, "ping-import-pending-later-" + encodeURIComponent(scope));
export function importedAlarms(scope: string) {
  const marker = new File(Paths.document, "ping-import-later-" + encodeURIComponent(scope));
  const checkpoint = marker.exists ? marker : pendingAlarms(scope);
  const data = checkpoint.exists ? decodeAlarms(checkpoint.textSync()) : null;
  return new Map(data?._tag === "Some" ? data.value : []);
}

// Serialize reads and writes to the OS queue, including account changes and sign-out.
let changes = Promise.resolve();
export function reconcilePhoneAlarms(
  input: {
    environmentId: EnvironmentId;
    scope: string;
    quietUntil: number;
    entries: PingStateEntries<"later"> | "off" | null;
  } | null,
) {
  changes = changes
    .then(async () => {
      const pending = new Set(
        (await Notifications.getAllScheduledNotificationsAsync()).map((r) => r.identifier),
      );
      if (!input) {
        await Promise.all(
          Array.from(pending)
            .filter((id) => id.startsWith("ping-later:"))
            .map((id) => Notifications.cancelScheduledNotificationAsync(id)),
        );
        return;
      }
      const { scope, entries, environmentId } = input;
      const plan = phoneAlarmPlan(
        scope,
        entries,
        readMessagingPrefs(),
        importedAlarms(scope),
        pending,
        Date.now(),
        Platform.OS === "ios" ? 64 : Infinity,
        input.quietUntil,
      );
      await Promise.all(
        plan.cancel.map((id) => Notifications.cancelScheduledNotificationAsync(id)),
      );
      if (!plan.schedule.length || !(await Notifications.getPermissionsAsync()).granted) return;
      const m = await getMessages();
      for (const { identifier, at, text, conversationKey } of plan.schedule) {
        if (at <= Date.now()) continue;
        await Notifications.scheduleNotificationAsync({
          identifier,
          content: {
            title: m(msg("Ping reminder")),
            body: text || m(msg("Open Later to see your saved message.")),
            sound: true,
            data: { environmentId, conversationKey },
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(at) },
        }).catch(() => undefined);
      }
    })
    .catch(() => undefined);
  return changes;
}
