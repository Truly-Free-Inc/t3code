import { describe, expect, it } from "vite-plus/test";

import {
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
          movedAside: false,
          pinned: true,
        },
      ],
      { cursor: { x: 300, y: 300 }, room: ROOM, avoiding: [] },
    );
    const placed = initial[0]!;
    expect(placed.rect).not.toBeNull();

    // Moving the pointer over the pinned answer card offers close directly instead of dodging.
    const inside = { x: placed.rect!.x + 10, y: placed.rect!.y + 10 };
    expect(tandemCardUnderPointer(initial, inside)).toEqual({
      id: "answer:b1",
      todo: "offer-close",
    });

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
      movedAside: false,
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

  it("still lets non-pinned notice cards dodge the pointer once", () => {
    const notice: PlacedTandemCard = {
      id: "notice",
      size: { width: 200, height: 50 },
      rect: { x: 400, y: 400, width: 200, height: 50 },
      movedAside: false,
    };
    expect(tandemCardUnderPointer([notice], { x: 420, y: 420 })).toEqual({
      id: "notice",
      todo: "move",
    });
  });
});
