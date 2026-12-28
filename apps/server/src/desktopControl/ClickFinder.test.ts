import { describe, expect, it } from "@effect/vitest";

import { parsePoint, tileAround, tileLayout, tileToGlobal } from "./ClickFinder.ts";

describe("parsePoint", () => {
  it("reads Holo's point from clean, loose and broken answers", () => {
    expect(parsePoint('{"x": 197, "y": 48}')).toEqual({ x: 197, y: 48 });
    expect(parsePoint("```json\n{ x: 12, y: 999 }\n```")).toEqual({ x: 12, y: 999 });
    expect(parsePoint('{"x":197, 48}')).toEqual({ x: 197, y: 48 });
    expect(parsePoint("nothing here")).toBeUndefined();
    expect(parsePoint('{"x": 1200, "y": 5}')).toBeUndefined();
  });
});

describe("tiles", () => {
  const rects = (width: number, height: number) =>
    tileLayout(width, height).map(({ id, rect }) => [id, rect.x, rect.y, rect.w, rect.h]);

  it("cuts displays as the helper does", () => {
    expect(rects(3440, 1440)).toEqual([
      ["left", 0, 0, 1840, 1440],
      ["right", 1600, 0, 1840, 1440],
    ]);
    expect(rects(1440, 2560)).toEqual([
      ["top", 0, 0, 1440, 1400],
      ["bottom", 0, 1160, 1440, 1400],
    ]);
    expect(rects(1728, 1117)).toEqual([["full", 0, 0, 1728, 1117]]);
  });

  it("maps a tile's 0-1000 answer to global display points", () => {
    const map = (display: { x: number; y: number }, width: number, height: number, at: number) =>
      tileToGlobal(display, tileLayout(width, height).at(-1)!.rect, { x: at, y: at });
    expect(map({ x: 1728, y: -200 }, 3440, 1440, 500)).toEqual({ x: 4248, y: 520 });
    expect(map({ x: -1440, y: 0 }, 1440, 2560, 1000)).toEqual({ x: 0, y: 2560 });
    expect(map({ x: 0, y: 0 }, 1728, 1117, 500)).toEqual({ x: 864, y: 558.5 });
  });

  it("looks closer on the tile that holds the point best", () => {
    const tiles = tileLayout(3440, 1440);
    expect(tileAround(tiles, { x: 1700, y: 700 })?.id).toBe("left");
    expect(tileAround(tiles, { x: 1750, y: 700 })?.id).toBe("right");
    expect(tileAround(tiles, { x: 4000, y: 700 })).toBeUndefined();
  });
});
