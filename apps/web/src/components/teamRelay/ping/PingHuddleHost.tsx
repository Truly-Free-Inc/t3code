import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import {
  huddleScreens,
  type HuddleCallState,
} from "@t3tools/client-runtime/state/ping-huddle-call";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { OwnerWindowContext } from "~/lib/ownerWindow";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { PortalContainerContext } from "../../ui/portal-container";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { useTeamRelayChatEnvironmentId } from "../teamRelayAvailability";
import { channelTitle } from "../teamRelayChat.logic";
import { PingHuddleIncomingCall } from "./PingHuddleIncomingCall";
import { TeamRelayPhotosProvider } from "../TeamRelayPhotosProvider";
import { PingHuddlePanel } from "./PingHuddlePanel";
import { PingHuddleScreenPicker } from "./PingHuddleScreenPicker";
import { PingHuddleScreenViewer } from "./PingHuddleScreenViewer";
import { useHuddleSidebarDockSlot } from "./PingHuddleSidebarDockSlot";
import { huddleCall, playHuddleTrack, useHuddle, useHuddleDevices } from "./pingHuddleClient";
import {
  closeHuddleScreenWindow,
  openHuddleScreenWindow,
  useHuddleScreenWindow,
} from "./pingHuddleScreenWindow";
import { HuddleAudioMonitor } from "./pingHuddleSpeaking";
import { useHuddleWindow } from "./pingHuddleWindow";

/** Huddles belong to the app and not to a page, so a call goes on wherever the person goes. */
export function PingHuddleHost() {
  const configs = useServerConfigs();
  const chatEnvironmentId = useTeamRelayChatEnvironmentId();
  const { call, ended } = useHuddle();
  const environmentId = call?.environmentId ?? chatEnvironmentId;
  if (environmentId === null) return null;
  const isOn = isPingFeatureOn(configs.get(environmentId), "huddles");
  if (!isOn && !call && ended === null) return null;
  return <Huddles key={environmentId} environmentId={environmentId} />;
}

function Huddles({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { call, ended } = useHuddle();
  const rings = useAtomValue(teamRelayEnvironment.huddleRings(environmentId));
  const miniWindow = useHuddleWindow((state) => state.open);
  const screenWindow = useHuddleScreenWindow((state) => state.open);
  const sidebarSlot = useHuddleSidebarDockSlot((state) => state.slot);
  const isNeeded = call !== null || rings.length > 0;
  const { data: overview } = useEnvironmentQuery(
    isNeeded ? teamRelayEnvironment.chatOverview({ environmentId, input: {} }) : null,
    useMessages(),
  );
  const titleOf = (groupId: string) => {
    const channel = overview?.channels.find((one) => one.groupId === groupId);
    return channel && overview ? channelTitle(channel, overview) : gt`Huddle`;
  };

  const isPoppedOut = miniWindow !== null;
  const isDockedInSidebar = call !== null && !isPoppedOut && sidebarSlot !== null;
  const isFloatingFallback = call !== null && !isPoppedOut && sidebarSlot === null;

  return (
    <TeamRelayPhotosProvider environmentId={environmentId} overview={overview}>
      {call ? (
        <>
          <HuddleSound />
          <HuddleAudioMonitor call={call} />
          <RemoteScreenAutoOpener call={call} />
        </>
      ) : null}

      {/* Phone-call style incoming invites & ended notices */}
      {ended !== null || rings.length > 0 ? (
        <div className="pointer-events-none fixed top-4 right-4 z-50 flex max-h-[calc(100dvh-2rem)] w-84 max-w-[calc(100vw-2rem)] flex-col gap-2.5 *:pointer-events-auto">
          {overview
            ? rings.map((ring, index) => (
                <PingHuddleIncomingCall
                  key={`${ring.huddle.huddleId}/${ring.at}`}
                  environmentId={environmentId}
                  ring={ring}
                  overview={overview}
                  title={titleOf(ring.groupId)}
                  playSound={index === 0}
                />
              ))
            : null}
          {ended !== null ? (
            <div className="rounded-xl bg-popover shadow-lg">
              <Alert variant="error">
                <AlertDescription>{ended}</AlertDescription>
                <AlertAction>
                  <Button size="xs" variant="ghost" onClick={huddleCall.dismissEnded}>
                    <T>Dismiss</T>
                  </Button>
                </AlertAction>
              </Alert>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Primary dock: in-flow inside the sidebar above the footer, so nothing gets stuck behind it */}
      {isDockedInSidebar && call && sidebarSlot
        ? createPortal(
            <section
              aria-label={gt`Huddle`}
              className="mx-2 mb-1.5 flex max-h-[min(23rem,46dvh)] min-h-0 flex-col overflow-hidden rounded-xl border border-sidebar-border bg-popover/95 text-popover-foreground shadow-xs"
            >
              <PingHuddlePanel
                call={call}
                overview={overview}
                title={titleOf(call.groupId)}
                variant="sidebar"
              />
            </section>,
            sidebarSlot,
          )
        : null}

      {/* Fallback floating card when the sidebar is collapsed, closed on mobile, or absent */}
      {isFloatingFallback && call ? (
        <div className="pointer-events-none fixed bottom-4 left-4 z-40 flex max-h-[calc(100dvh-5rem)] w-80 max-w-[calc(100vw-2rem)] flex-col *:pointer-events-auto">
          <section
            aria-label={gt`Huddle`}
            className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
          >
            <PingHuddlePanel
              call={call}
              overview={overview}
              title={titleOf(call.groupId)}
              variant="floating"
            />
          </section>
        </div>
      ) : null}

      {/* Pop-out huddle window */}
      {miniWindow && call
        ? createPortal(
            <div className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
              <title>{gt`Huddle`}</title>
              <OwnerWindowContext value={miniWindow.window}>
                <PortalContainerContext value={miniWindow.popups}>
                  <SharedTooltipProvider>
                    <PingHuddlePanel
                      call={call}
                      overview={overview}
                      title={titleOf(call.groupId)}
                      variant="popout"
                    />
                  </SharedTooltipProvider>
                </PortalContainerContext>
              </OwnerWindowContext>
            </div>,
            miniWindow.content,
          )
        : null}

      {/* Dedicated auto-fullscreen screenshare viewer window */}
      {screenWindow && call
        ? createPortal(
            <div className="flex h-dvh min-h-0 flex-col bg-black text-white">
              <title>{gt`Screen share`}</title>
              <OwnerWindowContext value={screenWindow.window}>
                <PortalContainerContext value={screenWindow.popups}>
                  <SharedTooltipProvider>
                    <PingHuddleScreenViewer call={call} overview={overview} />
                  </SharedTooltipProvider>
                </PortalContainerContext>
              </OwnerWindowContext>
            </div>,
            screenWindow.content,
          )
        : null}

      <PingHuddleScreenPicker />
    </TeamRelayPhotosProvider>
  );
}

/**
 * Automatically opens the separate fullscreen screenshare window when a remote participant starts
 * sharing their screen, and closes it when all remote screen shares end.
 */
function RemoteScreenAutoOpener({ call }: { readonly call: HuddleCallState }) {
  const autoOpenedRef = useRef<Set<string>>(new Set());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens/closes external screenshare BrowserWindow in response to remote screen tracks arriving or ending
  useEffect(() => {
    const activeRemote = huddleScreens(call.participants).flatMap((sessionId) => {
      if (sessionId === call.sessionId) return [];
      const owner = call.participants.find((one) => one.sessionId === sessionId);
      const track = call.peers.find((peer) => peer.sessionId === sessionId)?.tracks.screen;
      if (!owner || !track || owner.media.screenSince === null) return [];
      return [{ sessionId, key: `${sessionId}:${owner.media.screenSince}` }];
    });

    const activeKeys = new Set(activeRemote.map((entry) => entry.key));
    for (const seen of autoOpenedRef.current) {
      if (!activeKeys.has(seen)) autoOpenedRef.current.delete(seen);
    }

    const brandNew = activeRemote.find((entry) => !autoOpenedRef.current.has(entry.key));
    if (brandNew) {
      autoOpenedRef.current.add(brandNew.key);
      void openHuddleScreenWindow(brandNew.sessionId);
      return;
    }

    // If the open viewer was showing a remote screen that just ended, switch or close cleanly.
    const { open, activeSessionId } = useHuddleScreenWindow.getState();
    if (!open || activeSessionId === null || activeSessionId === call.sessionId) return;
    const stillLive = activeRemote.some((entry) => entry.sessionId === activeSessionId);
    if (!stillLive) {
      const next = activeRemote[0];
      if (next) useHuddleScreenWindow.setState({ activeSessionId: next.sessionId });
      else closeHuddleScreenWindow();
    }
  }, [call.participants, call.peers, call.sessionId]);

  return null;
}

/** Everyone's voice. Here and not in the panel, which moves between windows. */
function HuddleSound() {
  const { call } = useHuddle();
  const speaker = useHuddleDevices((devices) => devices.speaker);
  return call?.peers.map(({ sessionId, tracks }) =>
    tracks.audio ? (
      <audio
        key={sessionId}
        ref={(element) => playHuddleTrack(element, tracks.audio, speaker)}
        autoPlay
      />
    ) : null,
  );
}
