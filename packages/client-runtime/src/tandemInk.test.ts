import { expect, it } from "vite-plus/test";
import { changeInk, localInk, nearInk } from "./tandemInk.ts";

const ring = { id: 1, shape: "circle", points: [{ x: -200, y: 100 }], radius: 80 };
const box = {
  id: 2,
  shape: "highlight",
  points: [{ x: 10, y: 10 }],
  width: 140,
  height: 80,
  name: "save",
};

it("replaces named marks and clears by number, name or layer", () => {
  const marks = changeInk([ring, box], { op: "ink", mark: { ...box, id: 3 } });
  expect(marks.map((m) => m.id)).toEqual([1, 3]);
  expect(changeInk(marks, { op: "ink-clear", id: 1 })).toEqual([marks[1]]);
  expect(changeInk(marks, { op: "ink-clear", name: "save" })).toEqual([ring]);
  expect(changeInk(marks, { op: "ink-clear" })).toEqual([]);
});

it("maps physical pixels relative to each monitor, including negative origins", () => {
  const local = localInk(ring, { x: -1600, y: -100 }, 2);
  expect(local.points).toEqual([{ x: 700, y: 100 }]);
  expect(local.radius).toBe(40);
  expect(localInk(box, { x: 0, y: 0 }, 1).points).toEqual(box.points);
});

it("finds strokes and label bounds, never hollow interiors or arrow bounding boxes", () => {
  expect(nearInk(ring, { x: -200, y: 100 })).toBe(false);
  expect(nearInk(ring, { x: -119, y: 100 })).toBe(true);
  expect(nearInk(box, { x: 75, y: 50 })).toBe(false);
  expect(nearInk(box, { x: 75, y: 12 })).toBe(true);
  const arrow = {
    ...box,
    shape: "arrow",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
    ],
  };
  expect(nearInk(arrow, { x: 90, y: 10 })).toBe(false);
  expect(nearInk(arrow, { x: 40, y: 42 })).toBe(true);
  expect(nearInk(arrow, { x: 90, y: 10 }, { x: 80, y: 0, width: 40, height: 20 })).toBe(true);
});
