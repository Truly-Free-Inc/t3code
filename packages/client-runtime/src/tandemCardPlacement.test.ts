import { describe, expect, it } from "vite-plus/test";

import {
  cardPlacementPoint,
  type PlacedTandemCard,
  placeTandemCards,
  tandemCardUnderPointer,
} from "./tandemCardPlacement.ts";

const ROOM = { x: 0, y: 0, width: 1200, height: 800 };

describe("tandemCardPlacement", () => {
  it("keeps pinned answer cards in place on text updates and pointer hover instead of chasing the cursor", () => {
    const initial = placeTandemCards(
      [
        {
          id: "answer:b1",
          size: { width: 220, height: 60 },
          rect: null,
          pinned: true,
        },
      ],
      { cursor: { x: 300, y: 300 }, room: ROOM, avoiding: [] },
    );
    const placed = initial[0]!;
    expect(placed.rect).not.toBeNull();

    // Moving the pointer over the pinned answer card offers close directly instead of dodging.
    const inside = { x: placed.rect!.x + 10, y: placed.rect!.y + 10 };
    expect(tandemCardUnderPointer(initial, inside)).toBe("answer:b1");

    // Growing text while the cursor moved far away (or sits on the card) keeps the card pinned.
    const updated = placeTandemCards([{ ...placed, size: { width: 320, height: 110 } }], {
      cursor: inside,
      room: ROOM,
      avoiding: [],
    });
    expect(updated[0]!.rect).toEqual({
      x: placed.rect!.x,
      y: placed.rect!.y,
      width: 320,
      height: 110,
    });

    // Growing near the right edge clamps inside the room without jumping to a distant cursor.
    const nearEdge: PlacedTandemCard = {
      id: "answer:b1",
      size: { width: 320, height: 80 },
      rect: { x: 980, y: 200, width: 200, height: 60 },
      pinned: true,
    };
    const clamped = placeTandemCards([nearEdge], {
      cursor: { x: 100, y: 100 },
      room: ROOM,
      avoiding: [],
    });
    expect(clamped[0]!.rect).toEqual({
      x: 1200 - 8 - 320,
      y: 200,
      width: 320,
      height: 80,
    });
  });

  it("offers close immediately on a notice", () => {
    const notice: PlacedTandemCard = {
      id: "notice",
      size: { width: 200, height: 50 },
      rect: { x: 400, y: 400, width: 200, height: 50 },
    };
    expect(tandemCardUnderPointer([notice], { x: 420, y: 420 })).toBe("notice");
  });
});

it("routes each cue independently to its pinned position, target or pointer", () => {
  const pointer = { x: 1400, y: 200 };
  const pinned = { x: 200, y: 100, width: 200, height: 60 };
  const target = { x: -400, y: 100, width: 100, height: 40 };
  expect(cardPlacementPoint(pinned, target, pointer)).toEqual({ x: 300, y: 130 });
  expect(cardPlacementPoint(null, target, pointer)).toEqual({ x: -350, y: 120 });
  expect(cardPlacementPoint(null, undefined, pointer)).toEqual(pointer);

  const cue = {
    id: "notice",
    size: { width: 120, height: 40 },
    rect: null,
    target: cardPlacementPoint(null, target, pointer),
  };
  const [placed] = placeTandemCards([cue], {
    cursor: pointer,
    room: { ...ROOM, x: -1200 },
    avoiding: [],
  });
  expect(placed?.rect).toEqual({ x: -336, y: 66, width: 120, height: 40 });
});
