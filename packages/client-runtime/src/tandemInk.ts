import type { TandemInkChange, TandemInkMark } from "@t3tools/contracts/tandemSurface";
import { rectContains, type Rect, type Spot } from "./tandemCardPlacement.ts";

export function changeInk(marks: readonly TandemInkMark[], change: TandemInkChange) {
  if (change.op === "ink") {
    const { mark } = change;
    return [
      ...marks.filter((m) => m.id !== mark.id && (mark.name === undefined || m.name !== mark.name)),
      mark,
    ];
  }
  return marks.filter((m) =>
    change.id !== undefined
      ? m.id !== change.id
      : change.name !== undefined && m.name !== change.name,
  );
}

/** The Windows helper uses physical screen pixels. Only scale distances from this monitor's origin. */
export function localInk(mark: TandemInkMark, origin: Spot, scale: number): TandemInkMark {
  const dip = (n?: number) => (n === undefined ? undefined : n / scale);
  return {
    ...mark,
    points: mark.points.map((p) => ({ x: (p.x - origin.x) / scale, y: (p.y - origin.y) / scale })),
    radius: dip(mark.radius),
    width: dip(mark.width),
    height: dip(mark.height),
    stroke: dip(mark.stroke),
    size: dip(mark.size),
    wrap: dip(mark.wrap),
    corner: dip(mark.corner),
  };
}

export function nearInk(mark: TandemInkMark, p: Spot, label?: Rect) {
  if (label && rectContains(label, p)) return true;
  const [a, b] = mark.points;
  if (!a) return false;
  const x = p.x - a.x,
    y = p.y - a.y;
  const pad = 6 + (mark.stroke ?? 3) / 2;
  switch (mark.shape) {
    case "point":
      return Math.hypot(x, y) <= 20;
    case "circle":
      return Math.abs(Math.hypot(x, y) - (mark.radius ?? 0)) <= pad;
    case "rect":
    case "highlight": {
      const w = mark.width ?? 0,
        h = mark.height ?? 0;
      const r = Math.min(w / 2, h / 2, mark.corner ?? 8);
      const dx = Math.abs(x - w / 2) - w / 2 + r,
        dy = Math.abs(y - h / 2) - h / 2 + r;
      return (
        Math.abs(
          Math.hypot(Math.max(0, dx), Math.max(0, dy)) + Math.min(0, Math.max(dx, dy)) - r,
        ) <= pad
      );
    }
    case "line":
    case "arrow": {
      if (!b) return false;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - t * dx, y - t * dy) <= pad;
    }
    default:
      return false;
  }
}
