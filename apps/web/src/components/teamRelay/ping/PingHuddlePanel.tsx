import {
  huddleScreens,
  type HuddleCallState,
  type HuddleNotice,
} from "@t3tools/client-runtime/state/ping-huddle-call";
import type { HuddlePeerState, HuddleTrack } from "@t3tools/client-runtime/state/ping-huddle-mesh";
import type { PingHuddleParticipant } from "@t3tools/contracts/pingHuddle";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { useRouter } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  AudioLinesIcon,
  BlendIcon,
  ExternalLinkIcon,
  Maximize2Icon,
  MessageSquareIcon,
  MicIcon,
  MicOffIcon,
  Minimize2Icon,
  MonitorIcon,
  MonitorUpIcon,
  MonitorXIcon,
  PanelLeftIcon,
  PenToolIcon,
  PhoneOffIcon,
  PictureInPicture2Icon,
  VideoIcon,
  VideoOffIcon,
} from "lucide-react";

import { syncSidebarModeForSection } from "~/sidebarModeStore";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { TeamRelayAvatar } from "../TeamRelayAvatar";
import { displayName } from "../teamRelayChat.logic";
import { PingHuddleDevices } from "./PingHuddleDevices";
import { PingHuddleInvite } from "./PingHuddleInvite";
import { useHuddleAnnotations } from "./pingHuddleAnnotations";
import { huddleCall, showHuddleTrack, useHuddleDevices } from "./pingHuddleClient";
import { openHuddleScreenWindow } from "./pingHuddleScreenWindow";
import { useHuddleSpeaking, useIsHuddleSessionSpeaking } from "./pingHuddleSpeaking";
import {
  canOpenHuddleWindow,
  closeHuddleWindow,
  openHuddleWindow,
  revealMainWindow,
  setHuddleWindowFullscreen,
  useHuddleWindow,
} from "./pingHuddleWindow";

const NOTICES = {
  audio: msg("Your microphone can't be used, so you're muted."),
  camera: msg("Your camera can't be used."),
  screen: msg("Your screen can't be shared."),
  "screens-full": msg("Two people are already sharing. One of them has to stop first."),
  "too-large": msg(
    "This device's call setup is too big for the relay, so it can't connect to the others.",
  ),
} satisfies Record<HuddleNotice["kind"], unknown>;

type HuddlePanelVariant = "sidebar" | "floating" | "popout";

/** Adaptive huddle UI for sidebar dock, collapsed-sidebar floating card, and pop-out/fullscreen. */
export function PingHuddlePanel({
  call,
  overview,
  title,
  variant,
}: {
  readonly call: HuddleCallState;
  readonly overview: TeamRelayChatOverview | null;
  readonly title: string;
  readonly variant: HuddlePanelVariant;
}) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const isPopout = variant === "popout";
  const isSidebar = variant === "sidebar";
  const isPopoutFullscreen = useHuddleWindow((state) => state.isFullscreen);
  const backgroundBlur = useHuddleDevices((state) => state.backgroundBlur);
  const ownScreenAnnotations = useHuddleAnnotations(
    (state) => (state.byScreen[call.sessionId]?.length ?? 0) > 0,
  );

  const people = overview?.people ?? [];
  const { media, notice, participants, peers, sessionId } = call;
  const rootId = call.huddle?.rootId;
  const failed = peers.filter((peer) => peer.status === "failed");

  const openChat = () => {
    if (isPopout) revealMainWindow();
    syncSidebarModeForSection("messaging");
    void router.navigate({
      to: "/ping/chat",
      search: { c: `g:${call.groupId}`, ...(rootId ? { m: rootId, thread: true } : {}) },
    });
  };
  const share = () => {
    // The app asks which screen in its main window.
    if (isPopout && window.desktopBridge) revealMainWindow();
    void huddleCall.turnOn("screen");
  };

  // Remote screens open in the dedicated fullscreen viewer window; keep a quick-open banner here.
  const remoteScreens = huddleScreens(participants).flatMap((screenSessionId) => {
    if (screenSessionId === sessionId) return [];
    const track = peers.find((peer) => peer.sessionId === screenSessionId)?.tracks.screen;
    const owner = participants.find((one) => one.sessionId === screenSessionId);
    if (!track || !owner) return [];
    return [{ sessionId: screenSessionId, name: displayName(owner.pubkey, people) }];
  });

  const isSharingOwnScreen = media.screenSince !== null;

  return (
    <div
      className={`@container/huddle flex min-h-0 flex-1 flex-col ${
        isPopout ? "gap-3 p-3.5" : isSidebar ? "gap-2 p-2.5" : "gap-2.5 p-3"
      }`}
    >
      <div className="flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-success ring-2 ring-success/25"
        />
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{title}</h2>
        {participants.length > 0 ? (
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-messaging-muted text-xs tabular-nums">
            {participants.length}
          </span>
        ) : null}
        <PanelButton label={gt`Open the huddle's chat`} variant="ghost" onClick={openChat}>
          <MessageSquareIcon />
        </PanelButton>
        {isPopout ? (
          <>
            <PanelButton
              label={isPopoutFullscreen ? gt`Exit fullscreen` : gt`Fullscreen`}
              variant="ghost"
              onClick={() => setHuddleWindowFullscreen(!isPopoutFullscreen)}
            >
              {isPopoutFullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            </PanelButton>
            <PanelButton label={gt`Dock in sidebar`} variant="ghost" onClick={closeHuddleWindow}>
              <PanelLeftIcon />
            </PanelButton>
          </>
        ) : canOpenHuddleWindow() ? (
          <PanelButton
            label={gt`Pop out huddle`}
            variant="ghost"
            onClick={() => void openHuddleWindow()}
          >
            <PictureInPicture2Icon />
          </PanelButton>
        ) : null}
      </div>

      {notice ? (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <span>
              {m(NOTICES[notice.kind])}
              {notice.detail ? ` (${notice.detail})` : ""}
            </span>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="ghost" onClick={huddleCall.dismissNotice}>
              <T>Dismiss</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {failed.length > 0 ? (
        <Alert variant="error" size="compact">
          <AlertTitle>
            {gt`No connection to ${{
              names: failed.map((peer) => displayName(peer.pubkey, people)).join(", "),
            }}`}
          </AlertTitle>
          <AlertDescription>
            <T>
              Huddles connect people directly, and your network or theirs doesn't allow that. You
              can't hear each other. Another network, such as a phone's hotspot, often works.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Never mirror the sharer's own screen inside the huddle panel. */}
      {isSharingOwnScreen ? (
        <div className="flex shrink-0 items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-2.5 py-1.5 text-xs">
          <MonitorIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            <T>You're sharing your screen</T>
          </span>
          {ownScreenAnnotations ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openHuddleScreenWindow(sessionId)}
            >
              <PenToolIcon />
              <T>Annotations</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => huddleCall.turnOff("screen")}>
            <T>Stop</T>
          </Button>
        </div>
      ) : null}

      {remoteScreens.map((screen) => (
        <div
          key={screen.sessionId}
          className="flex shrink-0 items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs"
        >
          <MonitorIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {gt`${{ name: screen.name }} is sharing`}
          </span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => void openHuddleScreenWindow(screen.sessionId)}
          >
            <ExternalLinkIcon />
            <T>Watch</T>
          </Button>
        </div>
      ))}

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {call.joinedAt === null ? (
          <div className="flex flex-1 items-center justify-center py-4">
            <p role="status" className="text-messaging-muted text-sm">
              <T>Joining…</T>
            </p>
          </div>
        ) : isPopout ? (
          <PopoutParticipantStage call={call} people={people} />
        ) : (
          <CompactParticipantStage call={call} people={people} />
        )}
      </div>

      <div
        role="group"
        aria-label={gt`Huddle controls`}
        className={`flex shrink-0 flex-wrap items-center ${
          isPopout
            ? "mx-auto w-fit justify-center gap-2 rounded-full border border-border/80 bg-popover/90 px-3 py-1.5 shadow-sm"
            : "gap-1 pt-0.5"
        }`}
      >
        {media.audio ? (
          <PanelButton label={gt`Mute`} onClick={() => huddleCall.turnOff("audio")}>
            <MicIcon />
          </PanelButton>
        ) : (
          <PanelButton
            label={gt`Unmute`}
            variant="destructive-outline"
            onClick={() => void huddleCall.turnOn("audio")}
          >
            <MicOffIcon />
          </PanelButton>
        )}
        {media.video ? (
          <PanelButton
            label={gt`Turn camera off`}
            variant="secondary"
            onClick={() => huddleCall.turnOff("camera")}
          >
            <VideoIcon />
          </PanelButton>
        ) : (
          <PanelButton label={gt`Turn camera on`} onClick={() => void huddleCall.turnOn("camera")}>
            <VideoOffIcon />
          </PanelButton>
        )}
        {media.video ? (
          <PanelButton
            label={backgroundBlur ? gt`Turn background blur off` : gt`Blur camera background`}
            variant={backgroundBlur ? "secondary" : "outline"}
            onClick={() => {
              useHuddleDevices.setState({ backgroundBlur: !backgroundBlur });
              void huddleCall.switchCamera();
            }}
          >
            <BlendIcon />
          </PanelButton>
        ) : null}
        {isSharingOwnScreen ? (
          <PanelButton
            label={gt`Stop sharing your screen`}
            variant="secondary"
            onClick={() => huddleCall.turnOff("screen")}
          >
            <MonitorXIcon />
          </PanelButton>
        ) : (
          <PanelButton label={gt`Share your screen`} onClick={share}>
            <MonitorUpIcon />
          </PanelButton>
        )}
        {overview ? <PingHuddleInvite call={call} overview={overview} /> : null}
        <PingHuddleDevices />
        {!isPopout ? <div className="min-w-0 flex-1" /> : null}
        <PanelButton label={gt`Leave`} variant="destructive" onClick={huddleCall.leave}>
          <PhoneOffIcon />
        </PanelButton>
      </div>
    </div>
  );
}

/** An icon with its name in a tooltip. */
function PanelButton({
  label,
  variant = "outline",
  onClick,
  children,
}: {
  readonly label: string;
  readonly variant?: "outline" | "ghost" | "secondary" | "destructive" | "destructive-outline";
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={<Button size="icon-sm" variant={variant} aria-label={label} onClick={onClick} />}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function cameraTrackOf(
  call: HuddleCallState,
  participant: PingHuddleParticipant,
): HuddleTrack | null {
  if (!participant.media.video) return null;
  if (participant.sessionId === call.sessionId) return call.local.camera;
  return call.peers.find((peer) => peer.sessionId === participant.sessionId)?.tracks.camera ?? null;
}

/** Pop-out & fullscreen unified stage: one card per participant (video or centered avatar). */
function PopoutParticipantStage({
  call,
  people,
}: {
  readonly call: HuddleCallState;
  readonly people: TeamRelayChatOverview["people"];
}) {
  const gt = useGT();
  const count = call.participants.length;
  const gridCols =
    count <= 1
      ? "grid-cols-1"
      : count === 2
        ? "grid-cols-1 @[24rem]/huddle:grid-cols-2"
        : count <= 4
          ? "grid-cols-2"
          : "grid-cols-2 @[44rem]/huddle:grid-cols-3";

  return (
    <div
      role="list"
      aria-label={gt`In this huddle`}
      className={`grid min-h-0 flex-1 auto-rows-fr gap-2.5 ${gridCols}`}
    >
      {call.participants.map((participant) => {
        const isSelf = participant.sessionId === call.sessionId;
        const peer = call.peers.find((one) => one.sessionId === participant.sessionId);
        const camera = cameraTrackOf(call, participant);
        return (
          <StageCard
            key={participant.sessionId}
            participant={participant}
            peer={peer}
            camera={camera}
            isSelf={isSelf}
            people={people}
          />
        );
      })}
    </div>
  );
}

function StageCard({
  participant,
  peer,
  camera,
  isSelf,
  people,
}: {
  readonly participant: PingHuddleParticipant;
  readonly peer: HuddlePeerState | undefined;
  readonly camera: HuddleTrack | null;
  readonly isSelf: boolean;
  readonly people: TeamRelayChatOverview["people"];
}) {
  const gt = useGT();
  const isSpeaking = useIsHuddleSessionSpeaking(participant.sessionId);
  const name = displayName(participant.pubkey, people);
  const displayLabel = isSelf ? gt`${{ name }} (you)` : name;
  const status = isSelf ? "connected" : (peer?.status ?? "connecting");

  return (
    <div
      role="listitem"
      className={`relative flex min-h-36 flex-col items-center justify-center overflow-hidden rounded-xl border bg-muted/40 transition-shadow ${
        isSpeaking ? "border-success ring-2 ring-success/70" : "border-border/70"
      }`}
    >
      {camera ? (
        <video
          ref={(element) => showHuddleTrack(element, camera)}
          autoPlay
          muted
          playsInline
          aria-label={name}
          className={`h-full w-full object-cover ${isSelf ? "-scale-x-100" : ""}`}
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 p-4">
          <TeamRelayAvatar
            pubkey={participant.pubkey}
            people={people}
            size={48}
            surface="elevated"
            className={`transition-shadow ${
              isSpeaking
                ? "ring-2 ring-success ring-offset-2 ring-offset-background"
                : status === "connected"
                  ? ""
                  : "opacity-50"
            }`}
          />
          {status === "failed" ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={gt`Try connecting to ${{ name }} again`}
              onClick={() => huddleCall.retry(participant.sessionId)}
            >
              <T>Try again</T>
            </Button>
          ) : status !== "connected" ? (
            <span role="status" className="text-messaging-muted text-xs">
              {status === "connecting" ? gt`Connecting…` : gt`Reconnecting…`}
            </span>
          ) : null}
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-2">
        <span className="inline-flex max-w-[85%] items-center gap-1.5 truncate rounded-md bg-black/65 px-2 py-0.5 text-white text-xs font-medium backdrop-blur-xs">
          {isSpeaking ? (
            <AudioLinesIcon aria-label={gt`Speaking`} className="size-3.5 shrink-0 text-success" />
          ) : !participant.media.audio ? (
            <MicOffIcon aria-label={gt`Muted`} className="size-3.5 shrink-0 text-destructive" />
          ) : null}
          <span className="truncate">{displayLabel}</span>
        </span>
      </div>
    </div>
  );
}

/** Compact stage for sidebar-docked & floating cards: video tiles + audio-only rows (no duplicates). */
function CompactParticipantStage({
  call,
  people,
}: {
  readonly call: HuddleCallState;
  readonly people: TeamRelayChatOverview["people"];
}) {
  const gt = useGT();
  const speaking = useHuddleSpeaking((state) => state.speaking);

  const cameraEntries = call.participants.flatMap((participant) => {
    const track = cameraTrackOf(call, participant);
    if (!track) return [];
    const isSelf = participant.sessionId === call.sessionId;
    return [
      {
        participant,
        track,
        isSelf,
        name: displayName(participant.pubkey, people),
      },
    ];
  });

  const cameraIds = new Set(cameraEntries.map((entry) => entry.participant.sessionId));
  const audioOnly = call.participants.filter(
    (participant) => !cameraIds.has(participant.sessionId),
  );

  return (
    <>
      {cameraEntries.length > 0 ? (
        <div
          className={`grid shrink-0 gap-1.5 ${
            cameraEntries.length === 1 ? "grid-cols-1" : "grid-cols-2"
          }`}
        >
          {cameraEntries.map(({ participant, track, isSelf, name }) => {
            const isSpeaking = speaking.has(participant.sessionId);
            return (
              <figure
                key={`${participant.sessionId}/camera`}
                className={`relative overflow-hidden rounded-lg bg-black transition-shadow ${
                  isSpeaking ? "ring-2 ring-success" : "ring-1 ring-border/60"
                }`}
              >
                <video
                  ref={(element) => showHuddleTrack(element, track)}
                  autoPlay
                  muted
                  playsInline
                  aria-label={name}
                  className={`aspect-video w-full object-cover ${isSelf ? "-scale-x-100" : ""}`}
                />
                <figcaption className="absolute right-1 bottom-1 left-1 flex items-center gap-1">
                  <span className="inline-flex max-w-full items-center gap-1 truncate rounded bg-black/65 px-1.5 py-0.5 text-white text-2xs">
                    {isSpeaking ? (
                      <AudioLinesIcon
                        aria-label={gt`Speaking`}
                        className="size-3 shrink-0 text-success"
                      />
                    ) : !participant.media.audio ? (
                      <MicOffIcon
                        aria-label={gt`Muted`}
                        className="size-3 shrink-0 text-destructive"
                      />
                    ) : null}
                    <span className="truncate">{isSelf ? gt`${{ name }} (you)` : name}</span>
                  </span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : null}

      {audioOnly.length > 0 ? (
        <ul aria-label={gt`In this huddle`} className="grid gap-1">
          {audioOnly.map((participant) => (
            <ParticipantRow
              key={participant.sessionId}
              participant={participant}
              peer={call.peers.find((peer) => peer.sessionId === participant.sessionId)}
              isSelf={participant.sessionId === call.sessionId}
              people={people}
            />
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ParticipantRow({
  participant,
  peer,
  isSelf,
  people,
}: {
  readonly participant: PingHuddleParticipant;
  readonly peer: HuddlePeerState | undefined;
  readonly isSelf: boolean;
  readonly people: TeamRelayChatOverview["people"];
}) {
  const gt = useGT();
  const isSpeaking = useIsHuddleSessionSpeaking(participant.sessionId);
  const name = displayName(participant.pubkey, people);
  const status = isSelf ? "connected" : (peer?.status ?? "connecting");
  return (
    <li className="flex min-h-7 items-center gap-2 rounded-md px-1 text-sm">
      <TeamRelayAvatar
        pubkey={participant.pubkey}
        people={people}
        size={24}
        surface="elevated"
        className={`transition-shadow ${
          isSpeaking ? "ring-2 ring-success" : status === "connected" ? "" : "opacity-50"
        }`}
      />
      <span
        className={`min-w-0 flex-1 truncate text-xs ${
          isSpeaking ? "font-medium text-foreground" : "text-foreground/90"
        }`}
      >
        {isSelf ? gt`${{ name }} (you)` : name}
      </span>
      {status === "connected" ? (
        isSpeaking ? (
          <AudioLinesIcon
            aria-label={gt`Speaking`}
            className="size-3.5 shrink-0 text-success-foreground"
          />
        ) : participant.media.audio ? (
          <MicIcon
            aria-label={gt`Microphone on`}
            className="size-3.5 shrink-0 text-messaging-muted"
          />
        ) : (
          <MicOffIcon aria-label={gt`Muted`} className="size-3.5 shrink-0 text-messaging-muted" />
        )
      ) : status === "failed" ? (
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Try connecting to ${{ name }} again`}
          onClick={() => huddleCall.retry(participant.sessionId)}
        >
          <T>Try again</T>
        </Button>
      ) : (
        <span role="status" className="text-messaging-muted text-xs">
          {status === "connecting" ? gt`Connecting…` : gt`Reconnecting…`}
        </span>
      )}
    </li>
  );
}
