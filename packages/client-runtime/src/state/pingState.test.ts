import type { PingStateEvent } from "@t3tools/contracts/pingState";
import { describe, expect, it } from "vite-plus/test";

import {
  applyPingStateEvent,
  saveLocalChanges,
  withLocalChanges,
  type PingStateLocalChange,
} from "./pingState.ts";

const starred = (value: boolean | null, updatedAt: number) => ({
  id: "conversation:g:launch" as const,
  value: value === null ? null : { starred: value },
  updatedAt,
});
const event = (
  _tag: PingStateEvent["_tag"],
  entry: ReturnType<typeof starred>,
): PingStateEvent => ({
  _tag,
  docs: [{ doc: "sidebar", entries: [entry] }],
});

describe("Ping state on a client", () => {
  it("shows a change made here until the server has something as new", () => {
    let synced = applyPingStateEvent({}, event("snapshot", starred(false, 10)));
    const shown = (changes: ReadonlyArray<PingStateLocalChange>) =>
      withLocalChanges("sidebar", synced.sidebar!, changes)["conversation:g:launch"]?.value;
    const pending: ReadonlyArray<PingStateLocalChange> = [
      {
        update: 1,
        doc: "sidebar",
        id: "conversation:g:launch",
        value: { starred: true },
        savedAt: null,
      },
    ];
    expect(shown(pending)).toEqual({ starred: true });

    // Saved, but the subscription hasn't caught up: no flicker back to the old value.
    const saved = saveLocalChanges(pending, 1, { doc: "sidebar", entries: [starred(true, 20)] });
    expect(shown(saved)).toEqual({ starred: true });

    // Another computer removed it afterwards, and that is newer than the saved change.
    synced = applyPingStateEvent(synced, event("changed", starred(null, 30)));
    expect(shown(saved)).toBe(null);
  });
});
