import { reconcilePhoneAlarms } from "./pingPhoneAlarms";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import { pingScope } from "@t3tools/client-runtime/state/ping-sidebar";
import { phoneSidebar } from "../../../../../packages/client-runtime/src/state/pingMobileSidebar";
import { messagingNotifyReason } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatMessage, TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Notifications from "expo-notifications";
import { getMessages, msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { environmentServerConfigsAtom } from "../../state/server";
import { buildMessagingNotificationContent } from "./messagingNotificationContent";
import { readMessagingPrefs } from "./messagingPrefsStore";
import { messagingEnvironmentIdAtom, teamRelayEnvironment } from "./messagingState";

const MESSAGING_ANDROID_CHANNEL_ID = "messaging-alerts";
const HANDLED_LIMIT = 500;

const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | null =>
  AsyncResult.isSuccess(result) ? result.value : null;

let androidChannelReady = false;

async function ensureAndroidMessagingChannel(): Promise<void> {
  if (Platform.OS !== "android" || androidChannelReady) return;
  const resolve = await getMessages();
  await Notifications.setNotificationChannelAsync(MESSAGING_ANDROID_CHANNEL_ID, {
    name: resolve(msg("Messages")),
    importance: Notifications.AndroidImportance.HIGH,
  });
  androidChannelReady = true;
}

async function scheduleLocalMessagingNotification(input: {
  /** False once the person signed out, which can happen while this waits. */
  readonly stillWatching: () => boolean;
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly conversationKey: string;
  readonly message: TeamRelayChatMessage;
}): Promise<void> {
  const permissions = await Notifications.getPermissionsAsync();
  if (!permissions.granted) return;
  await ensureAndroidMessagingChannel();
  const resolve = await getMessages();
  const { title, body } = buildMessagingNotificationContent({
    overview: input.overview,
    conversationKey: input.conversationKey,
    message: input.message,
    resolve,
  });
  if (!input.stillWatching()) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      sound: true,
      // Opaque routing keys only; notificationPayload.ts routes these via messagingPushPath.
      data: {
        environmentId: input.environmentId,
        conversationKey: input.conversationKey,
        ...(input.message.rootId ? { rootId: input.message.rootId } : {}),
      },
    },
    trigger: Platform.OS === "android" ? { channelId: MESSAGING_ANDROID_CHANNEL_ID } : null,
  });
}

/** Signing out: message alerts and due reminders already in the tray show the account's messages. */
export async function dismissMessagingNotifications(): Promise<void> {
  await reconcilePhoneAlarms(null);
  const presented = await Notifications.getPresentedNotificationsAsync();
  await Promise.all(
    presented
      .filter(
        ({ request }) =>
          typeof request.content.data?.conversationKey === "string" ||
          request.identifier.startsWith("ping-later:") ||
          request.identifier.startsWith("ping-scheduled:"),
      )
      .map(({ request }) => Notifications.dismissNotificationAsync(request.identifier)),
  );
}

/**
 * Watches the active Messaging environment for incoming DMs and mentions and fires local OS
 * notifications when notification permission is granted. Message text is never logged.
 */
export function installMessagingNotifications(registry: AtomRegistry.AtomRegistry): () => void {
  let watching: { readonly environmentId: EnvironmentId; readonly stop: () => void } | null = null;
  let overview: TeamRelayChatOverview | null = null;
  let lastSequence = 0;
  // Reconnecting replays recent messages, so what was already handled is remembered by id.
  const handled = new Set<string>();

  const delivered = new Map<string, number>();
  const stopWatching = () => {
    watching?.stop();
    watching = null;
    overview = null;
    lastSequence = 0;
  };

  const watchEnvironment = (environmentId: EnvironmentId) => {
    stopWatching();
    const later = teamRelayEnvironment.pingDocument(environmentId, "later");
    const subscribedAt = teamRelayEnvironment.pingSubscribedAt(environmentId);
    let started: number | undefined;
    let stopLater: (() => void) | undefined;
    let enabled: boolean | undefined;
    let scheduledEnabled = false;
    const scheduled = teamRelayEnvironment.pingDocument(environmentId, "scheduled");
    let stopScheduled: (() => void) | undefined;
    const reconcile = () => {
      if (!overview || enabled === undefined) return;
      void reconcilePhoneAlarms({
        environmentId,
        scope: pingScope(environmentId, overview.me),
        entries: enabled ? registry.get(later) : "off",
      });
    };
    const active = AppState.addEventListener("change", (state) => {
      if (state === "active") reconcile();
    });
    const failures = () => {
      if (!scheduledEnabled || !overview) return;
      started ??= registry.get(subscribedAt) ?? undefined;
      if (started === undefined) return;
      const scope = pingScope(environmentId, overview.me);
      for (const { id, value, updatedAt } of Object.values(registry.get(scheduled) ?? {})) {
        if (value?.state !== "failed" || value.hostKey !== overview.me || updatedAt < started)
          continue;
        const identifier = "ping-scheduled:" + scope + ":" + id;
        if (delivered.get(identifier) === updatedAt) continue;
        delivered.set(identifier, updatedAt);
        if (
          registry.get(environmentServerConfigsAtom).get(environmentId)?.settings
            .messagingDoNotDisturb
        )
          continue;
        const announce = async () => {
          if (!(await Notifications.getPermissionsAsync()).granted) return;
          await ensureAndroidMessagingChannel();
          const m = await getMessages();
          if (!scheduledEnabled || !overview || scope !== pingScope(environmentId, overview.me))
            return;
          await Notifications.scheduleNotificationAsync({
            identifier,
            content: {
              title: m(msg("Scheduled message failed")),
              body: value.error || m(msg("No room to send.")),
              sound: true,
              data: { environmentId, conversationKey: "g:" + value.groupId },
            },
            trigger: Platform.OS === "android" ? { channelId: MESSAGING_ANDROID_CHANNEL_ID } : null,
          });
        };
        void announce().catch(() => undefined);
      }
    };
    const stopOverview = registry.subscribe(
      teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
      (result) => {
        const previous = overview?.me;
        overview = valueOf(result);
        if (overview?.me === previous) return;
        reconcile();
        failures();
      },
      { immediate: true },
    );
    let stopSidebar: (() => void) | undefined;
    const sidebar = teamRelayEnvironment.pingDocument(environmentId, "sidebar");
    const stopSettings = registry.subscribe(
      environmentServerConfigsAtom,
      (configs) => {
        const config = configs.get(environmentId);
        if (!config) return;
        const next = isPingFeatureOn(config, "later");
        if (enabled !== next) {
          enabled = next;
          stopLater?.();
          stopLater = enabled ? registry.subscribe(later, reconcile) : undefined;
          reconcile();
        }
        scheduledEnabled = isPingFeatureOn(config, "scheduledSend");
        if (scheduledEnabled && !stopScheduled) {
          const stopStart = registry.subscribe(subscribedAt, failures, { immediate: true });
          const stopEntries = registry.subscribe(scheduled, failures, { immediate: true });
          stopScheduled = () => {
            stopStart();
            stopEntries();
          };
        } else if (!scheduledEnabled) {
          stopScheduled?.();
          stopScheduled = undefined;
          started = undefined;
        }
        if (isPingFeatureOn(configs.get(environmentId), "sidebar"))
          stopSidebar ??= registry.mount(sidebar);
        else {
          stopSidebar?.();
          stopSidebar = undefined;
        }
      },
      { immediate: true },
    );
    const stopIncoming = registry.subscribe(
      teamRelayEnvironment.chatIncoming({
        environmentId,
        input: { conversation: null, incoming: true },
      }),
      (result) => {
        const state = valueOf(result);
        if (state === null || state.sequence <= lastSequence) return;
        const fresh = state.events.filter(
          (entry) => entry.sequence > lastSequence && !handled.has(entry.message.id),
        );
        lastSequence = state.sequence;
        if (overview === null || fresh.length === 0) return;
        for (const entry of fresh) handled.add(entry.message.id);
        for (const id of handled) {
          if (handled.size <= HANDLED_LIMIT) break;
          handled.delete(id);
        }
        const serverConfig = registry.get(environmentServerConfigsAtom).get(environmentId);
        if (serverConfig?.settings.messagingDoNotDisturb === true) return;
        const device = readMessagingPrefs();
        const overrides = stopSidebar
          ? phoneSidebar(device, pingScope(environmentId, overview.me), registry.get(sidebar)).prefs
              .notifyOverrides
          : device.notifyOverrides;
        const now = Date.now() / 1000;
        for (const entry of fresh) {
          const reason = messagingNotifyReason({
            overview,
            key: entry.key,
            message: entry.message,
            inThread: entry.inThread,
            groupMentioned: entry.groupMentioned,
            global: "dms-and-mentions",
            overrides,
            now,
          });
          if (reason === null) continue;
          void scheduleLocalMessagingNotification({
            stillWatching: () => watching?.environmentId === environmentId,
            environmentId,
            overview,
            conversationKey: entry.key,
            message: entry.message,
          }).catch(() => undefined);
        }
      },
      { immediate: true },
    );
    watching = {
      environmentId,
      stop: () => {
        enabled = undefined;
        scheduledEnabled = false;
        active.remove();
        stopScheduled?.();
        stopLater?.();
        stopSettings();
        stopSidebar?.();
        stopOverview();
        stopIncoming();
      },
    };
  };

  const stopEnvironment = registry.subscribe(
    messagingEnvironmentIdAtom,
    (environmentId) => {
      if (environmentId === watching?.environmentId) return;
      if (environmentId === null) stopWatching();
      else watchEnvironment(environmentId);
    },
    { immediate: true },
  );

  return () => {
    stopEnvironment();
    stopWatching();
  };
}
