import { expect, it } from "vite-plus/test";
import { decodeOverlay, localReview } from "./TandemOverlay.ts";

it("accepts only overlay messages and projects a review onto its own display", () => {
  const review = decodeOverlay(
    JSON.stringify({ kind: "review", rect: [-900, 150, 300, 48], label: "Send", seconds: 2 }),
  );
  if (review?.kind !== "review") throw new Error("missing review");
  expect(localReview(review, { x: -1200, y: 0 }, 1.5, { width: 800, height: 600 })).toEqual({
    x: 200,
    y: 100,
    width: 200,
  });
  expect(localReview(review, { x: 0, y: 0 }, 1, { width: 800, height: 600 })).toBeNull();
  expect(decodeOverlay('{"kind":"angle","degrees":-30}')).toEqual({ kind: "angle", degrees: -30 });
  expect(decodeOverlay('{"kind":"review","rect":[]}')).toBeUndefined();
  expect(decodeOverlay('{"kind":"click"}')).toBeUndefined();
});
