import { expect, it, vi } from "vite-plus/test";
import {
  createDraftQueue,
  draftDestination,
  restoreDraft,
  toWireDraft,
  wireDraftId,
} from "./pingDrafts.ts";

it("coalesces typing across threads and keeps a send's deletion ahead of a late acknowledgement", async () => {
  vi.useFakeTimers({ now: 0 });
  try {
    const queue = createDraftQueue();
    const first = Promise.withResolvers<boolean>();
    const save = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(true);
    const id = "g:general";
    const value = { text: "first", attachments: [], updatedAt: 1 };
    queue.put({ id, value }, save);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    expect(queue.get(id)?.value).toEqual(value);
    const thread = id + ":" + "a".repeat(64);
    queue.put({ id: thread, value }, save);
    const edited = { ...value, text: "changed" };
    queue.put({ id: thread, value: edited }, save);
    queue.put({ id, value: null }, save);
    first.resolve(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(save).toHaveBeenCalledTimes(1);
    expect(queue.get(id)?.value).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenLastCalledWith([
      { id: thread, value: edited },
      { id, value: null },
    ]);
    expect(queue.get(id)).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("restores a thread's direct parent, channel choice and picked person even when names collide", () => {
  const rootId = "a".repeat(64);
  const chosen = { displayName: "Sam", pubkey: "b".repeat(64) };
  const draft = {
    text: "@Sam @here",
    attachments: [],
    picked: [chosen],
    groupMention: "here",
    replyTo: "c".repeat(64),
    alsoToChannel: true,
  } as const;
  const wire = toWireDraft(draft, 42);
  expect(wire.mentions).toEqual([chosen.pubkey]);
  expect(draftDestination(wireDraftId("g:general/" + rootId))).toEqual({
    key: "g:general",
    rootId,
  });
  expect(restoreDraft(wire, { people: [{ ...chosen, pubkey: "d".repeat(64) }, chosen] })).toEqual(
    draft,
  );
});
