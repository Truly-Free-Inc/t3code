import { appAtomRegistry } from "~/rpc/atomRegistry";
import { recordNotification } from "~/state/notifications";
import { useAtomValue } from "@effect/atom-react";
import { pingMayAlert } from "@t3tools/client-runtime/state/ping-notify";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingHuddleRing } from "@t3tools/contracts/pingHuddle";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { T, useGT } from "gt-react";
import { PhoneIcon, PhoneIncomingIcon, PhoneOffIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { getClientSettings, useClientSettings } from "~/hooks/useSettings";
import { useServerConfigs } from "~/state/entities";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  notificationTag,
} from "~/threadNotifications";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { TeamRelayAvatar } from "../TeamRelayAvatar";
import { usePresenceClock } from "../TeamRelayPresence";
import { displayName } from "../teamRelayChat.logic";
import { huddleCall } from "./pingHuddleClient";
import { startHuddleRingtone } from "./pingHuddleRingtone";
import { revealMainWindow } from "./pingHuddleWindow";

/** Incoming phone-call notification for a huddle invite with repeating ringtone and OS alert. */
export function PingHuddleIncomingCall({
  environmentId,
  ring,
  overview,
  title,
  playSound,
}: {
  readonly environmentId: EnvironmentId;
  readonly ring: PingHuddleRing;
  readonly overview: TeamRelayChatOverview;
  readonly title: string;
  /** Only the primary incoming ring plays audio so simultaneous invites don't clash. */
  readonly playSound: boolean;
}) {
  const gt = useGT();
  const act = useAtomCommand(teamRelayEnvironment.huddleAction, { reportFailure: false });
  const global = useClientSettings((settings) => settings.messagingNotifications);
  const overrides = useClientSettings((settings) => settings.messagingConversationNotify);
  const doNotDisturb =
    useServerConfigs().get(environmentId)?.settings.messagingDoNotDisturb === true;
  const synced = useAtomValue(teamRelayEnvironment.pingNotifySynced(environmentId));
  const now = usePresenceClock() / 1000;
  const [silenced, setSilenced] = useState(false);

  const kind = overview.channels.find(({ groupId }) => groupId === ring.groupId)?.kind ?? "private";
  const key = `g:${ring.groupId}`;
  const isQuiet =
    synced === "loading" ||
    !pingMayAlert({
      key,
      kind,
      settings: { global, overrides, doNotDisturb, synced, mutesImported: true },
      now,
    });

  const { huddle, groupId, from } = ring;
  const callerName = displayName(from, overview.people);
  const notificationHeading = gt`Incoming huddle from ${{ name: callerName }}`;
  const notificationBody = gt`${{ title }}. Click to answer.`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays repeating phone ringtone while this call is ringing and unsilenced
  useEffect(() => {
    if (isQuiet || silenced || !playSound) return;
    return startHuddleRingtone(() => hasNotificationSound(getClientSettings().notificationMode));
  }, [isQuiet, silenced, playSound]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows persistent OS notification when app is unfocused, closed when ringing ends
  useEffect(() => {
    if (isQuiet) return;
    recordNotification(appAtomRegistry, environmentId, {
      id: huddle.huddleId,
      kind: "Huddle",
      title: notificationHeading,
      target: key,
      at: Date.now(),
    });
    return showIncomingCallNotification(huddle.huddleId, notificationHeading, notificationBody);
  }, [isQuiet, huddle.huddleId, notificationHeading, notificationBody, environmentId, key]);

  if (isQuiet) return null;

  return (
    <section
      role="region"
      aria-label={notificationHeading}
      className="overflow-hidden rounded-2xl border border-success/40 bg-popover p-3.5 text-popover-foreground shadow-2xl ring-1 ring-success/20"
    >
      <div className="flex items-start gap-3">
        <div className="relative shrink-0">
          <TeamRelayAvatar
            pubkey={from}
            people={overview.people}
            size={48}
            surface="elevated"
            className="ring-2 ring-success"
          />
          <span
            aria-hidden
            className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-success text-white shadow-sm ring-2 ring-popover"
          >
            <PhoneIncomingIcon className="size-3" />
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-success-foreground text-xs font-medium">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            <T>Incoming huddle</T>
          </div>
          <p className="mt-0.5 truncate font-semibold text-sm text-foreground">{callerName}</p>
          <p className="truncate text-messaging-muted text-xs">{title}</p>
        </div>

        <SharedTooltipTrigger
          label={silenced ? gt`Unmute ringtone` : gt`Silence ringtone`}
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={silenced ? gt`Unmute ringtone` : gt`Silence ringtone`}
              onClick={() => setSilenced((muted) => !muted)}
            />
          }
        >
          {silenced ? <VolumeXIcon /> : <Volume2Icon />}
        </SharedTooltipTrigger>
      </div>

      <div className="mt-3.5 flex items-center gap-2">
        <Button
          size="sm"
          variant="destructive"
          className="flex-1"
          onClick={() =>
            void act({
              environmentId,
              input: { _tag: "decline", groupId, huddleId: huddle.huddleId },
            })
          }
        >
          <PhoneOffIcon />
          <T>Decline</T>
        </Button>
        <Button
          size="sm"
          variant="default"
          className="flex-1"
          onClick={() => void huddleCall.join({ environmentId, groupId, huddle })}
        >
          <PhoneIcon />
          <T>Join</T>
        </Button>
      </div>
    </section>
  );
}

function showIncomingCallNotification(huddleId: string, title: string, body: string): () => void {
  const { notificationMode } = getClientSettings();
  if (
    document.hasFocus() ||
    !hasDesktopNotifications(notificationMode) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return () => undefined;
  }
  try {
    const notification = new Notification(title, {
      body,
      tag: notificationTag(`huddle:${huddleId}`),
      requireInteraction: true,
      silent: true,
    });
    notification.addEventListener("click", () => {
      notification.close();
      revealMainWindow();
    });
    return () => notification.close();
  } catch {
    return () => undefined;
  }
}
