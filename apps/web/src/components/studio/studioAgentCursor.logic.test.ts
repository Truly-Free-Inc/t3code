import { describe, expect, it } from "vite-plus/test";

import { StudioCursorMotion, studioCursorTarget } from "./studioAgentCursor.logic";

const FRAME = 1 / 60;

/** Steps `motion` at 60 fps from `from` for `seconds`, returning each frame with its time. */
function run(motion: StudioCursorMotion, from: number, seconds: number) {
  const frames = [];
  for (let time = from; time <= from + seconds; time += FRAME) {
    frames.push({ time, ...motion.evaluate(time) });
  }
  return frames;
}

describe("StudioCursorMotion", () => {
  it("rounds off with a trail mid-glide, lands quickly, then settles into a dart and stops", () => {
    const motion = new StudioCursorMotion({ x: 100, y: 100 }, 0);
    motion.moveTo({ x: 500, y: 350 }, 0);
    const glide = run(motion, 0, 0.3);
    expect(Math.max(...glide.map((frame) => frame.morph))).toBeGreaterThan(0.5);
    expect(glide.some((frame) => frame.trail.length > 0)).toBe(true);

    expect(glide.at(-1)).toMatchObject({ x: 500, y: 350 });

    // It holds the orb briefly on landing, settles into a dart, and the animation-frame loop ends.
    const settle = run(motion, 0.3, 3);
    const stopped = settle.findIndex((frame) => !frame.animating);
    expect(settle[stopped]!.time).toBeLessThan(1.2);
    expect(settle.slice(stopped).every((frame) => !frame.animating)).toBe(true);
    expect(settle.at(-1)).toMatchObject({ morph: 0, trail: [] });
  });

  it("clicks where it lands when a command returns mid-glide", () => {
    const motion = new StudioCursorMotion({ x: 0, y: 0 }, 0);
    motion.moveTo({ x: 300, y: 200 }, 0);
    motion.click(0.05);
    expect(motion.evaluate(0.06).ripples).toEqual([]);
    const ripples = run(motion, 0.07, 0.3).flatMap((frame) => frame.ripples);
    expect(ripples[0]).toMatchObject({ x: 300, y: 200 });
    expect(run(motion, 0.37, 3).at(-1)).toMatchObject({ animating: false, ripples: [] });
  });
});

describe("studioCursorTarget", () => {
  it("keeps a command's spot inside the canvas area, nudged per call", () => {
    const a = studioCursorTarget("command:shape.rect", 1, 800, 600);
    const again = studioCursorTarget("command:shape.rect", 2, 800, 600);
    expect(Math.hypot(a.x - again.x, a.y - again.y)).toBeLessThan(70);
    for (const point of [a, again, studioCursorTarget("method:ui.inspect", 3, 800, 600)]) {
      expect(point.x).toBeGreaterThan(800 * 0.22 - 24);
      expect(point.x).toBeLessThan(800 * 0.78 + 24);
      expect(point.y).toBeGreaterThan(600 * 0.25 - 24);
      expect(point.y).toBeLessThan(600 * 0.8 + 24);
    }
  });
});
