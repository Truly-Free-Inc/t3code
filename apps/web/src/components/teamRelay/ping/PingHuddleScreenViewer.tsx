import {
  huddleScreens,
  type HuddleCallState,
} from "@t3tools/client-runtime/state/ping-huddle-call";
import type { HuddleTrack } from "@t3tools/client-runtime/state/ping-huddle-mesh";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  AudioLinesIcon,
  CircleDotIcon,
  HeadphonesIcon,
  HighlighterIcon,
  Maximize2Icon,
  MicIcon,
  MicOffIcon,
  Minimize2Icon,
  PenToolIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { displayName } from "../teamRelayChat.logic";
import {
  ANNOTATION_COLORS,
  clearScreenAnnotations,
  computeContainedVideoRect,
  extendAnnotationStroke,
  pruneExpiredLaserStrokes,
  renderAnnotationStrokes,
  startAnnotationStroke,
  undoLastAnnotation,
  useHuddleAnnotations,
  type AnnotationTool,
} from "./pingHuddleAnnotations";
import { huddleCall, showHuddleTrack } from "./pingHuddleClient";
import {
  closeHuddleScreenWindow,
  focusHuddleControls,
  setHuddleScreenFullscreen,
  useHuddleScreenWindow,
} from "./pingHuddleScreenWindow";
import { useHuddleSpeaking } from "./pingHuddleSpeaking";

interface SharedScreenEntry {
  readonly sessionId: string;
  readonly pubkey: string;
  readonly label: string;
  readonly track: HuddleTrack;
  readonly isSelf: boolean;
}

const TOOLBAR_IDLE_MS = 3_000;
const STROKE_FLUSH_MS = 35;

/** Full-bleed screenshare viewer with fullscreen controls, speaker badge, and live annotation. */
export function PingHuddleScreenViewer({
  call,
  overview,
}: {
  readonly call: HuddleCallState;
  readonly overview: TeamRelayChatOverview | null;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const people = overview?.people ?? [];
  const activeSessionId = useHuddleScreenWindow((state) => state.activeSessionId);
  const isFullscreen = useHuddleScreenWindow((state) => state.isFullscreen);
  const speaking = useHuddleSpeaking((state) => state.speaking);
  const byScreen = useHuddleAnnotations((state) => state.byScreen);

  const [annotating, setAnnotating] = useState(false);
  const [tool, setTool] = useState<AnnotationTool>("pen");
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [toolbarBump, setToolbarBump] = useState(0);
  const toolbarHoveredRef = useRef(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<{
    id: string;
    screenSessionId: string;
    pending: number[];
    flushTimer: number | undefined;
  } | null>(null);

  const screens: SharedScreenEntry[] = huddleScreens(call.participants).flatMap((sessionId) => {
    const isSelf = sessionId === call.sessionId;
    const track = isSelf
      ? call.local.screen
      : call.peers.find((peer) => peer.sessionId === sessionId)?.tracks.screen;
    const owner = call.participants.find((one) => one.sessionId === sessionId);
    if (!track || !owner) return [];
    const name = displayName(owner.pubkey, people);
    return [
      {
        sessionId,
        pubkey: owner.pubkey,
        label: isSelf ? gt`Your screen` : gt`${{ name }}'s screen`,
        track,
        isSelf,
      },
    ];
  });

  const current =
    screens.find((entry) => entry.sessionId === activeSessionId) ??
    screens.find((entry) => !entry.isSelf) ??
    screens[0] ??
    null;

  const strokes = current ? (byScreen[current.sessionId] ?? []) : [];
  const selfPubkey =
    overview?.me ?? call.participants.find((one) => one.sessionId === call.sessionId)?.pubkey ?? "";

  const speakerNames = call.participants
    .filter((participant) => speaking.has(participant.sessionId))
    .map((participant) => displayName(participant.pubkey, people));

  const revealToolbar = () => {
    setToolbarVisible(true);
    setToolbarBump((count) => count + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-hides the floating screenshare toolbar after idle timeout
  useEffect(() => {
    if (!toolbarVisible && toolbarBump >= 0) return;
    const timer = ownerWindow.setTimeout(() => {
      if (!toolbarHoveredRef.current) setToolbarVisible(false);
    }, TOOLBAR_IDLE_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [ownerWindow, toolbarBump, toolbarVisible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape exits fullscreen or stops annotating in the dedicated screenshare window
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isFullscreen) {
        event.preventDefault();
        setHuddleScreenFullscreen(false);
      } else if (annotating) {
        event.preventDefault();
        setAnnotating(false);
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => {
      ownerWindow.removeEventListener("keydown", onKeyDown);
    };
  }, [annotating, isFullscreen, ownerWindow]);

  const drawCanvas = () => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const video = videoRef.current;
    if (!canvas || !container) return;
    const dpr = ownerWindow.devicePixelRatio || 1;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const rect = computeContainedVideoRect(
      width,
      height,
      video?.videoWidth ?? 0,
      video?.videoHeight ?? 0,
    );
    renderAnnotationStrokes(ctx, rect, strokes, Date.now());
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs imperative canvas drawing with strokes, resize, and temporary laser pointer fade
  useEffect(() => {
    drawCanvas();
    const hasLaser = strokes.some((stroke) => stroke.tool === "laser");
    let laserTimer: number | undefined;
    if (hasLaser) {
      laserTimer = ownerWindow.setInterval(() => {
        const stillHasLaser = pruneExpiredLaserStrokes(Date.now());
        drawCanvas();
        if (!stillHasLaser && laserTimer !== undefined) {
          ownerWindow.clearInterval(laserTimer);
          laserTimer = undefined;
        }
      }, 50);
    }
    const onResize = () => drawCanvas();
    ownerWindow.addEventListener("resize", onResize);
    return () => {
      ownerWindow.removeEventListener("resize", onResize);
      if (laserTimer !== undefined) ownerWindow.clearInterval(laserTimer);
    };
  });

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container) return null;
    const bounds = container.getBoundingClientRect();
    const rect = computeContainedVideoRect(
      bounds.width,
      bounds.height,
      video?.videoWidth ?? 0,
      video?.videoHeight ?? 0,
    );
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = (event.clientX - bounds.left - rect.x) / rect.width;
    const y = (event.clientY - bounds.top - rect.y) / rect.height;
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  };

  const flushPendingPoints = () => {
    const stroke = activeStrokeRef.current;
    if (!stroke || stroke.pending.length === 0) return;
    const batch = stroke.pending.splice(0);
    extendAnnotationStroke(stroke.screenSessionId, stroke.id, batch);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!annotating || !current || event.button !== 0) return;
    const pt = pointFromEvent(event);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const id = startAnnotationStroke({
      screenSessionId: current.sessionId,
      authorPubkey: selfPubkey,
      authorSessionId: call.sessionId,
      tool,
      color,
      x: pt.x,
      y: pt.y,
    });
    activeStrokeRef.current = {
      id,
      screenSessionId: current.sessionId,
      pending: [],
      flushTimer: undefined,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    revealToolbar();
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    const pt = pointFromEvent(event);
    if (!pt) return;
    stroke.pending.push(pt.x, pt.y);
    if (stroke.flushTimer === undefined) {
      stroke.flushTimer = ownerWindow.setTimeout(() => {
        if (activeStrokeRef.current === stroke) stroke.flushTimer = undefined;
        flushPendingPoints();
      }, STROKE_FLUSH_MS);
    }
  };

  const finishStroke = () => {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    ownerWindow.clearTimeout(stroke.flushTimer);
    flushPendingPoints();
    activeStrokeRef.current = null;
  };

  const showControls = toolbarVisible || annotating || !isFullscreen;

  return (
    <div
      ref={containerRef}
      className="relative flex h-dvh w-screen select-none items-center justify-center overflow-hidden bg-black text-white"
      onMouseMove={revealToolbar}
    >
      {current ? (
        <>
          <video
            ref={(element) => {
              videoRef.current = element;
              showHuddleTrack(element, current.track);
            }}
            autoPlay
            muted
            playsInline
            onLoadedMetadata={drawCanvas}
            aria-label={current.label}
            className="h-full w-full object-contain"
          />
          <canvas
            ref={canvasRef}
            aria-label={gt`Screen annotations`}
            className={`absolute inset-0 h-full w-full ${annotating ? "cursor-crosshair" : "pointer-events-none"}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
          />
        </>
      ) : (
        <div className="flex flex-col items-center gap-3 text-sm text-white/75">
          <p>
            <T>No screen is being shared right now.</T>
          </p>
          <Button size="sm" variant="secondary" onClick={focusHuddleControls}>
            <HeadphonesIcon />
            <T>Back to huddle controls</T>
          </Button>
        </div>
      )}

      <div
        onMouseEnter={() => {
          toolbarHoveredRef.current = true;
          setToolbarVisible(true);
        }}
        onMouseLeave={() => {
          toolbarHoveredRef.current = false;
          revealToolbar();
        }}
        className={`absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 transition-opacity duration-200 ${
          showControls ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex max-w-full flex-wrap items-center gap-1.5 rounded-xl border border-white/15 bg-black/85 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
          {screens.length > 1 ? (
            <div className="flex items-center gap-1">
              {screens.map((entry) => (
                <button
                  key={entry.sessionId}
                  type="button"
                  onClick={() =>
                    useHuddleScreenWindow.setState({ activeSessionId: entry.sessionId })
                  }
                  className={`cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    current?.sessionId === entry.sessionId
                      ? "bg-white/20 text-white"
                      : "text-white/70 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          ) : current ? (
            <span className="max-w-52 truncate px-1 text-xs font-medium text-white/90">
              {current.label}
            </span>
          ) : null}

          {speakerNames.length > 0 ? (
            <span
              role="status"
              className="inline-flex items-center gap-1 rounded-full bg-success/20 px-2 py-0.5 text-xs font-medium text-success ring-1 ring-success/40"
            >
              <AudioLinesIcon aria-hidden className="size-3.5" />
              <span className="max-w-36 truncate">{speakerNames.join(", ")}</span>
            </span>
          ) : null}

          <div className="mx-1 h-4 w-px bg-white/15" />

          <SharedTooltipTrigger
            label={call.media.audio ? gt`Mute` : gt`Unmute`}
            render={
              <Button
                size="icon-xs"
                variant={call.media.audio ? "media-action" : "destructive"}
                aria-label={call.media.audio ? gt`Mute` : gt`Unmute`}
                onClick={() =>
                  call.media.audio ? huddleCall.turnOff("audio") : void huddleCall.turnOn("audio")
                }
              />
            }
          >
            {call.media.audio ? <MicIcon /> : <MicOffIcon />}
          </SharedTooltipTrigger>

          {current ? (
            <Button
              size="xs"
              variant={annotating ? "default" : "media-action"}
              aria-pressed={annotating}
              onClick={() => setAnnotating((on) => !on)}
            >
              <PenToolIcon />
              <T>Annotate</T>
            </Button>
          ) : null}

          <Button size="xs" variant="media-action" onClick={focusHuddleControls}>
            <HeadphonesIcon />
            <T>Huddle controls</T>
          </Button>

          <Button
            size="xs"
            variant="media-action"
            onClick={() => setHuddleScreenFullscreen(!isFullscreen)}
          >
            {isFullscreen ? (
              <>
                <Minimize2Icon />
                <T>Exit fullscreen</T>
              </>
            ) : (
              <>
                <Maximize2Icon />
                <T>Fullscreen</T>
              </>
            )}
          </Button>

          <SharedTooltipTrigger
            label={gt`Close screen viewer`}
            render={
              <Button
                size="icon-xs"
                variant="media-action"
                aria-label={gt`Close screen viewer`}
                onClick={closeHuddleScreenWindow}
              />
            }
          >
            <XIcon />
          </SharedTooltipTrigger>
        </div>

        {annotating && current ? (
          <div
            role="toolbar"
            aria-label={gt`Annotation tools`}
            className="flex flex-wrap items-center gap-1 rounded-xl border border-white/15 bg-black/90 px-2.5 py-1.5 shadow-xl backdrop-blur-md"
          >
            {(
              [
                { id: "pen", label: gt`Pen`, icon: PenToolIcon },
                { id: "highlighter", label: gt`Highlighter`, icon: HighlighterIcon },
                { id: "arrow", label: gt`Arrow`, icon: ArrowUpRightIcon },
                { id: "laser", label: gt`Laser pointer`, icon: CircleDotIcon },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <SharedTooltipTrigger
                key={id}
                label={label}
                render={
                  <Button
                    size="icon-xs"
                    variant={tool === id ? "default" : "media-action"}
                    aria-label={label}
                    aria-pressed={tool === id}
                    onClick={() => setTool(id)}
                  />
                }
              >
                <Icon />
              </SharedTooltipTrigger>
            ))}

            <div className="mx-1 h-4 w-px bg-white/15" />

            <div
              role="radiogroup"
              aria-label={gt`Annotation color`}
              className="flex items-center gap-1.5 px-1"
            >
              {ANNOTATION_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color === swatch}
                  aria-label={swatch}
                  onClick={() => setColor(swatch)}
                  style={{ backgroundColor: swatch }}
                  className={`size-4 cursor-pointer rounded-full transition-transform ${
                    color === swatch
                      ? "scale-115 ring-2 ring-white ring-offset-1 ring-offset-black"
                      : "opacity-80 hover:opacity-100"
                  }`}
                />
              ))}
            </div>

            <div className="mx-1 h-4 w-px bg-white/15" />

            <SharedTooltipTrigger
              label={gt`Undo`}
              render={
                <Button
                  size="icon-xs"
                  variant="media-action"
                  aria-label={gt`Undo`}
                  onClick={() => undoLastAnnotation(current.sessionId, call.sessionId)}
                />
              }
            >
              <Undo2Icon />
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              label={gt`Clear annotations`}
              render={
                <Button
                  size="icon-xs"
                  variant="media-action"
                  aria-label={gt`Clear annotations`}
                  onClick={() => clearScreenAnnotations(current.sessionId)}
                />
              }
            >
              <Trash2Icon />
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </div>
    </div>
  );
}
