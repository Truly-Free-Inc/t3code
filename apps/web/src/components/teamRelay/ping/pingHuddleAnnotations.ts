/**
 * Collaborative real-time screen annotations for Ping huddles, synced peer-to-peer over the
 * huddle mesh's negotiated WebRTC DataChannel with zero server or relay changes.
 *
 * All coordinates are normalized `[0, 1] x [0, 1]` relative to the rendered video content rect so
 * drawings align across any aspect ratio, window size, or fullscreen transition.
 */
import { create } from "zustand";

import { randomUUID } from "~/lib/utils";
import { huddleCall } from "./pingHuddleClient";

export type AnnotationTool = "pen" | "highlighter" | "arrow" | "laser";

export const ANNOTATION_COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#38bdf8", "#ffffff"] as const;

export const LASER_TTL_MS = 2_400;
const MAX_STROKES_PER_SCREEN = 250;
const MAX_POINTS_PER_STROKE = 2_000;

export interface AnnotationStroke {
  readonly id: string;
  readonly screenSessionId: string;
  readonly authorPubkey: string;
  readonly authorSessionId: string;
  readonly tool: AnnotationTool;
  readonly color: string;
  /** Normalized flat pairs `[x0, y0, x1, y1, ...]`, each in `[0, 1]`. */
  readonly points: ReadonlyArray<number>;
  readonly createdAt: number;
}

type AnnotationWireMessage =
  | {
      readonly _tag: "annotation-stroke";
      readonly stroke: Omit<AnnotationStroke, "authorPubkey" | "authorSessionId" | "createdAt">;
    }
  | {
      readonly _tag: "annotation-points";
      readonly screenSessionId: string;
      readonly id: string;
      readonly points: ReadonlyArray<number>;
    }
  | {
      readonly _tag: "annotation-undo";
      readonly screenSessionId: string;
      readonly id: string;
    }
  | {
      readonly _tag: "annotation-clear";
      readonly screenSessionId: string;
      readonly authorSessionId?: string;
    };

export interface ContainedRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Computes the rendered rectangle of an `object-contain` video inside its container so normalized
 * annotation coordinates map cleanly onto actual shared-screen pixels without letterbox drift.
 */
export function computeContainedVideoRect(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): ContainedRect {
  if (containerWidth <= 0 || containerHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { x: 0, y: 0, width: containerWidth, height: containerHeight };
  }
  const containerAspect = containerWidth / containerHeight;
  const videoAspect = videoWidth / videoHeight;
  if (videoAspect > containerAspect) {
    const height = containerWidth / videoAspect;
    return { x: 0, y: (containerHeight - height) / 2, width: containerWidth, height };
  }
  const width = containerHeight * videoAspect;
  return { x: (containerWidth - width) / 2, y: 0, width, height: containerHeight };
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function sanitizePoints(points: unknown): number[] {
  if (!Array.isArray(points)) return [];
  const out: number[] = [];
  const max = Math.min(points.length, MAX_POINTS_PER_STROKE * 2);
  for (let i = 0; i + 1 < max; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (
      typeof x === "number" &&
      typeof y === "number" &&
      Number.isFinite(x) &&
      Number.isFinite(y)
    ) {
      out.push(clamp01(x), clamp01(y));
    }
  }
  return out;
}

const VALID_TOOLS = new Set<AnnotationTool>(["pen", "highlighter", "arrow", "laser"]);

export function parseAnnotationMessage(raw: string): AnnotationWireMessage | null {
  if (raw.length > 64 * 1024) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  switch (record._tag) {
    case "annotation-stroke": {
      const stroke = record.stroke as Record<string, unknown> | undefined;
      if (
        !stroke ||
        typeof stroke.id !== "string" ||
        typeof stroke.screenSessionId !== "string" ||
        typeof stroke.color !== "string" ||
        typeof stroke.tool !== "string" ||
        !VALID_TOOLS.has(stroke.tool as AnnotationTool)
      ) {
        return null;
      }
      const points = sanitizePoints(stroke.points);
      if (points.length < 2) return null;
      return {
        _tag: "annotation-stroke",
        stroke: {
          id: stroke.id.slice(0, 64),
          screenSessionId: stroke.screenSessionId.slice(0, 64),
          tool: stroke.tool as AnnotationTool,
          color: stroke.color.slice(0, 32),
          points,
        },
      };
    }
    case "annotation-points": {
      if (typeof record.screenSessionId !== "string" || typeof record.id !== "string") return null;
      const points = sanitizePoints(record.points);
      if (points.length < 2) return null;
      return {
        _tag: "annotation-points",
        screenSessionId: record.screenSessionId.slice(0, 64),
        id: record.id.slice(0, 64),
        points,
      };
    }
    case "annotation-undo": {
      if (typeof record.screenSessionId !== "string" || typeof record.id !== "string") return null;
      return {
        _tag: "annotation-undo",
        screenSessionId: record.screenSessionId.slice(0, 64),
        id: record.id.slice(0, 64),
      };
    }
    case "annotation-clear": {
      if (typeof record.screenSessionId !== "string") return null;
      return {
        _tag: "annotation-clear",
        screenSessionId: record.screenSessionId.slice(0, 64),
        ...(typeof record.authorSessionId === "string"
          ? { authorSessionId: record.authorSessionId.slice(0, 64) }
          : {}),
      };
    }
    default:
      return null;
  }
}

export const useHuddleAnnotations = create<{
  readonly byScreen: Readonly<Record<string, ReadonlyArray<AnnotationStroke>>>;
}>(() => ({ byScreen: {} }));

function appendStroke(stroke: AnnotationStroke): void {
  useHuddleAnnotations.setState((state) => {
    const existing = state.byScreen[stroke.screenSessionId] ?? [];
    const next = [...existing.filter((entry) => entry.id !== stroke.id), stroke].slice(
      -MAX_STROKES_PER_SCREEN,
    );
    return { byScreen: { ...state.byScreen, [stroke.screenSessionId]: next } };
  });
}

function appendStrokePoints(
  screenSessionId: string,
  id: string,
  extraPoints: ReadonlyArray<number>,
): void {
  useHuddleAnnotations.setState((state) => {
    const existing = state.byScreen[screenSessionId];
    if (!existing) return state;
    const index = existing.findIndex((entry) => entry.id === id);
    if (index === -1) return state;
    const target = existing[index]!;
    const merged =
      target.tool === "arrow"
        ? // Arrow keeps start point + latest end point.
          [target.points[0]!, target.points[1]!, extraPoints.at(-2)!, extraPoints.at(-1)!]
        : [...target.points, ...extraPoints].slice(0, MAX_POINTS_PER_STROKE * 2);
    const updated = [...existing];
    updated[index] = { ...target, points: merged, createdAt: Date.now() };
    return { byScreen: { ...state.byScreen, [screenSessionId]: updated } };
  });
}

function removeStroke(screenSessionId: string, id: string): void {
  useHuddleAnnotations.setState((state) => {
    const existing = state.byScreen[screenSessionId];
    if (!existing) return state;
    const filtered = existing.filter((entry) => entry.id !== id);
    if (filtered.length === existing.length) return state;
    return { byScreen: { ...state.byScreen, [screenSessionId]: filtered } };
  });
}

function clearScreenStrokes(screenSessionId: string, authorSessionId?: string): void {
  useHuddleAnnotations.setState((state) => {
    const existing = state.byScreen[screenSessionId];
    if (!existing || existing.length === 0) return state;
    const next = authorSessionId
      ? existing.filter((entry) => entry.authorSessionId !== authorSessionId)
      : [];
    return { byScreen: { ...state.byScreen, [screenSessionId]: next } };
  });
}

export function startAnnotationStroke(input: {
  readonly screenSessionId: string;
  readonly authorPubkey: string;
  readonly authorSessionId: string;
  readonly tool: AnnotationTool;
  readonly color: string;
  readonly x: number;
  readonly y: number;
}): string {
  const id = randomUUID();
  const points = [clamp01(input.x), clamp01(input.y)];
  const stroke: AnnotationStroke = {
    id,
    screenSessionId: input.screenSessionId,
    authorPubkey: input.authorPubkey,
    authorSessionId: input.authorSessionId,
    tool: input.tool,
    color: input.color,
    points,
    createdAt: Date.now(),
  };
  appendStroke(stroke);
  const msg: AnnotationWireMessage = {
    _tag: "annotation-stroke",
    stroke: {
      id,
      screenSessionId: input.screenSessionId,
      tool: input.tool,
      color: input.color,
      points,
    },
  };
  huddleCall.sendData(JSON.stringify(msg));
  return id;
}

export function extendAnnotationStroke(
  screenSessionId: string,
  id: string,
  points: ReadonlyArray<number>,
): void {
  const clean = sanitizePoints(points);
  if (clean.length < 2) return;
  appendStrokePoints(screenSessionId, id, clean);
  const msg: AnnotationWireMessage = {
    _tag: "annotation-points",
    screenSessionId,
    id,
    points: clean,
  };
  huddleCall.sendData(JSON.stringify(msg));
}

export function undoLastAnnotation(screenSessionId: string, authorSessionId: string): void {
  const strokes = useHuddleAnnotations.getState().byScreen[screenSessionId] ?? [];
  const lastOwn = [...strokes]
    .reverse()
    .find((entry) => entry.authorSessionId === authorSessionId && entry.tool !== "laser");
  if (!lastOwn) return;
  removeStroke(screenSessionId, lastOwn.id);
  const msg: AnnotationWireMessage = {
    _tag: "annotation-undo",
    screenSessionId,
    id: lastOwn.id,
  };
  huddleCall.sendData(JSON.stringify(msg));
}

export function clearScreenAnnotations(screenSessionId: string): void {
  clearScreenStrokes(screenSessionId);
  const msg: AnnotationWireMessage = {
    _tag: "annotation-clear",
    screenSessionId,
  };
  huddleCall.sendData(JSON.stringify(msg));
}

export function pruneExpiredLaserStrokes(nowMs: number): boolean {
  const { byScreen } = useHuddleAnnotations.getState();
  let changed = false;
  let hasActiveLaser = false;
  const nextByScreen: Record<string, ReadonlyArray<AnnotationStroke>> = {};
  for (const [screenId, strokes] of Object.entries(byScreen)) {
    const kept = strokes.filter((stroke) => {
      if (stroke.tool !== "laser") return true;
      const alive = nowMs - stroke.createdAt < LASER_TTL_MS;
      if (alive) hasActiveLaser = true;
      else changed = true;
      return alive;
    });
    nextByScreen[screenId] = kept;
  }
  if (changed) useHuddleAnnotations.setState({ byScreen: nextByScreen });
  return hasActiveLaser;
}

/** Draws all active strokes for one screen onto `ctx` inside the given `rect`. */
export function renderAnnotationStrokes(
  ctx: CanvasRenderingContext2D,
  rect: ContainedRect,
  strokes: ReadonlyArray<AnnotationStroke>,
  nowMs: number,
): void {
  if (rect.width <= 0 || rect.height <= 0 || strokes.length === 0) return;
  const scale = Math.max(1, Math.min(rect.width, rect.height) / 720);

  for (const stroke of strokes) {
    const { points, tool, color } = stroke;
    if (points.length < 2) continue;

    let alpha = 1;
    if (tool === "laser") {
      const age = nowMs - stroke.createdAt;
      if (age >= LASER_TTL_MS) continue;
      alpha = Math.max(0, 1 - age / LASER_TTL_MS);
    } else if (tool === "highlighter") {
      alpha = 0.36;
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (tool === "arrow" && points.length >= 4) {
      const x0 = rect.x + points[0]! * rect.width;
      const y0 = rect.y + points[1]! * rect.height;
      const x1 = rect.x + points.at(-2)! * rect.width;
      const y1 = rect.y + points.at(-1)! * rect.height;
      const lineWidth = 4 * scale;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      const angle = Math.atan2(y1 - y0, x1 - x0);
      const headLen = 16 * scale;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(
        x1 - headLen * Math.cos(angle - Math.PI / 6),
        y1 - headLen * Math.sin(angle - Math.PI / 6),
      );
      ctx.lineTo(
        x1 - headLen * Math.cos(angle + Math.PI / 6),
        y1 - headLen * Math.sin(angle + Math.PI / 6),
      );
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.lineWidth = (tool === "highlighter" ? 18 : tool === "laser" ? 6 : 3.5) * scale;
      if (tool === "laser") {
        ctx.shadowColor = color;
        ctx.shadowBlur = 10 * scale;
      }
      ctx.beginPath();
      const startX = rect.x + points[0]! * rect.width;
      const startY = rect.y + points[1]! * rect.height;
      ctx.moveTo(startX, startY);
      if (points.length === 2) {
        ctx.lineTo(startX + 0.1, startY + 0.1);
      } else {
        for (let i = 2; i < points.length; i += 2) {
          ctx.lineTo(rect.x + points[i]! * rect.width, rect.y + points[i + 1]! * rect.height);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

// Subscribe once to incoming WebRTC DataChannel annotations and call resets.
huddleCall.onData((from, payload) => {
  const message = parseAnnotationMessage(payload);
  if (!message) return;
  switch (message._tag) {
    case "annotation-stroke":
      appendStroke({
        ...message.stroke,
        authorPubkey: from.pubkey,
        authorSessionId: from.sessionId,
        createdAt: Date.now(),
      });
      break;
    case "annotation-points":
      appendStrokePoints(message.screenSessionId, message.id, message.points);
      break;
    case "annotation-undo":
      removeStroke(message.screenSessionId, message.id);
      break;
    case "annotation-clear":
      clearScreenStrokes(message.screenSessionId, message.authorSessionId);
      break;
  }
});

huddleCall.subscribe(() => {
  const { call } = huddleCall.getState();
  if (!call) {
    if (Object.keys(useHuddleAnnotations.getState().byScreen).length > 0) {
      useHuddleAnnotations.setState({ byScreen: {} });
    }
    return;
  }
  const activeScreens = new Set(
    call.participants
      .filter((participant) => participant.media.screenSince !== null)
      .map((participant) => participant.sessionId),
  );
  const { byScreen } = useHuddleAnnotations.getState();
  let removed = false;
  const kept: Record<string, ReadonlyArray<AnnotationStroke>> = {};
  for (const [screenId, strokes] of Object.entries(byScreen)) {
    if (activeScreens.has(screenId)) kept[screenId] = strokes;
    else removed = true;
  }
  if (removed) useHuddleAnnotations.setState({ byScreen: kept });
});
