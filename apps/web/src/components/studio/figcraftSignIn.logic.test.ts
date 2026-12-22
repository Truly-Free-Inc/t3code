import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { FigcraftSession } from "./figcraftSessionClient";
import {
  FIGCRAFT_RETRY_DELAY_MS,
  figcraftRefreshDelayMs,
  figcraftSignInFailureNotice,
  startFigcraftSignIn,
} from "./figcraftSignIn.logic";

const ready = (token: string, expiresIn = 3600): FigcraftSession => ({
  status: "ready",
  server: "wss://figcraft.example/",
  token,
  expiresIn,
});

function harness(answers: Array<FigcraftSession | Error>) {
  const fetchSession = vi.fn(async () => {
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    if (next instanceof Error) throw next;
    return next;
  });
  const signIn = vi.fn<(server: string, token: string) => void>();
  const onNotice = vi.fn<(notice: string | null) => void>();
  const stop = startFigcraftSignIn({ fetchSession, signIn, onNotice });
  return { fetchSession, signIn, onNotice, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("startFigcraftSignIn", () => {
  it("signs in, then re-mints and re-sends five minutes before expiry", async () => {
    const h = harness([ready("t1"), ready("t2")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.signIn).toHaveBeenCalledWith("wss://figcraft.example/", "t1");
    expect(h.onNotice).toHaveBeenLastCalledWith(null);

    await vi.advanceTimersByTimeAsync(3300_000 - 1);
    expect(h.fetchSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.signIn).toHaveBeenLastCalledWith("wss://figcraft.example/", "t2");
    h.stop();
  });

  it("shows the unbound message and sends nothing", async () => {
    const message = "The Hub isn't connected to TruSphere. Connect it in Settings → Messaging.";
    const h = harness([{ status: "unbound", message }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onNotice).toHaveBeenLastCalledWith(message);
    expect(h.signIn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIGCRAFT_RETRY_DELAY_MS * 10);
    expect(h.fetchSession).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the company server is disabled", async () => {
    const h = harness([{ status: "disabled" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.signIn).not.toHaveBeenCalled();
    expect(h.onNotice).toHaveBeenLastCalledWith(null);
  });

  it("retries a failure once after a minute, then stops", async () => {
    const h = harness([new Error("offline."), new Error("still offline")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onNotice).toHaveBeenLastCalledWith(
      "Couldn't sign FigCraft in to the company server: offline.",
    );
    await vi.advanceTimersByTimeAsync(FIGCRAFT_RETRY_DELAY_MS);
    expect(h.fetchSession).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(FIGCRAFT_RETRY_DELAY_MS * 10);
    expect(h.fetchSession).toHaveBeenCalledTimes(2);
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it("recovers on the retry and clears the notice", async () => {
    const h = harness([new Error("offline"), ready("t1")]);
    await vi.advanceTimersByTimeAsync(FIGCRAFT_RETRY_DELAY_MS);
    expect(h.signIn).toHaveBeenCalledWith("wss://figcraft.example/", "t1");
    expect(h.onNotice).toHaveBeenLastCalledWith(null);
    h.stop();
  });

  it("drops an answer that arrives after stop and cancels the refresh", async () => {
    const h = harness([ready("t1")]);
    h.stop();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(h.signIn).not.toHaveBeenCalled();
    expect(h.onNotice).not.toHaveBeenCalled();
    expect(h.fetchSession).toHaveBeenCalledTimes(1);
  });
});

describe("figcraftRefreshDelayMs", () => {
  it("leads expiry by five minutes, or half the life of a short token", () => {
    expect(figcraftRefreshDelayMs(3600)).toBe(3300_000);
    expect(figcraftRefreshDelayMs(400)).toBe(200_000);
    expect(figcraftRefreshDelayMs(0)).toBe(5_000);
  });
});

it("formats failure reasons without a doubled period", () => {
  expect(figcraftSignInFailureNotice(new Error("timed out."))).toBe(
    "Couldn't sign FigCraft in to the company server: timed out.",
  );
  expect(figcraftSignInFailureNotice("")).toBe(
    "Couldn't sign FigCraft in to the company server: unknown error.",
  );
});
