import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ScopedThreadRef,
  StudioAutomationRequest,
  StudioHostStatus,
  ThreadId,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  closedStudioHostStatus,
  dispatchStudioAutomationRequest,
  representativeStudioScope,
  type StudioAutomationWindow,
} from "./studioAutomationDispatch";
import type { StudioFrameGrid } from "./studioAgentCursor.logic";
import { BEFORE_BUDGET_MS, createStudioAgentCursorCaptures } from "./studioAgentCursorCapture";
import type { StudioConnectionEntry } from "./studioConnections";
import type { StudioHostConnection } from "./studioHost";
import { STUDIO_WINDOW_SCOPE } from "./studioStore";

const ENV = "env-a" as EnvironmentId;
const OTHER_ENV = "env-b" as EnvironmentId;
const ref = (threadId: string, environmentId = ENV): ScopedThreadRef => ({
  environmentId,
  threadId: threadId as ThreadId,
});

const status = (overrides: Partial<StudioHostStatus> = {}): StudioHostStatus => ({
  ...closedStudioHostStatus(false),
  open: true,
  appId: "photocraft",
  files: true,
  ...overrides,
});

const connection = (request: StudioHostConnection["request"] = async () => null) =>
  ({
    open: () => {},
    saved: () => {},
    signIn: () => {},
    request,
    dispose: () => {},
  }) satisfies StudioHostConnection;

/** Each thread's one Studio tab in these fakes, unless `tabs` lists none for it. */
const tabScope = (thread: ScopedThreadRef) => `${scopedThreadKey(thread)}::studio:tab`;

function fakeWindow(
  options: {
    shown?: ScopedThreadRef | null;
    studioWindow?: boolean;
    studioWindowEnvironmentId?: string | null;
    /** Threads (by id) that have a Studio tab; every thread when absent. */
    tabs?: readonly string[];
    saveFile?: StudioAutomationWindow["saveFile"];
  } = {},
) {
  const entries = new Map<string, StudioConnectionEntry>();
  const listeners = new Set<() => void>();
  const calls: Array<[string, ...unknown[]]> = [];
  const win: StudioAutomationWindow = {
    environmentId: ENV,
    entries: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    focused: () => true,
    shownThread: () => options.shown ?? null,
    isStudioWindow: () => options.studioWindow ?? false,
    studioWindowScope: () => (options.studioWindow ? STUDIO_WINDOW_SCOPE : null),
    studioWindowEnvironmentId: () =>
      options.studioWindowEnvironmentId === undefined ? ENV : options.studioWindowEnvironmentId,
    workspaceRoot: (thread) => (thread.threadId === "t-root" ? null : `/ws/${thread.threadId}`),
    selectApp: (...args) => calls.push(["selectApp", ...args]),
    openDocument: (...args) => calls.push(["openDocument", ...args]),
    studioTabScope: (thread) =>
      options.tabs === undefined || options.tabs.includes(thread.threadId)
        ? tabScope(thread)
        : null,
    newStudioTabScope: (thread) => `${scopedThreadKey(thread)}::studio:new`,
    showStudio: (...args) => calls.push(["showStudio", ...args]),
    agentCursor: () => null,
    saveFile: options.saveFile ?? (async () => ({ status: "saved" })),
  };
  const register = (scope: string, entry: StudioConnectionEntry) => {
    entries.set(scope, entry);
    for (const listener of listeners) listener();
  };
  return { win, entries, register, calls, listeners };
}

const request = (overrides: Partial<StudioAutomationRequest>): StudioAutomationRequest => ({
  requestId: "r1",
  operation: "status",
  threadId: null,
  timeoutMs: 5_000,
  ...overrides,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("representativeStudioScope", () => {
  it("prefers the routed thread, then the Studio window, then the latest, within the environment", () => {
    const { win, entries } = fakeWindow({ shown: ref("t2") });
    entries.set(tabScope(ref("x", OTHER_ENV)), {
      connection: connection(),
      status: status(),
    });
    expect(representativeStudioScope(win)).toBeNull();
    entries.set(tabScope(ref("t1")), { connection: connection(), status: status() });
    entries.set(tabScope(ref("t3")), { connection: connection(), status: status() });
    expect(representativeStudioScope(win)).toBe(tabScope(ref("t3")));
    entries.set(STUDIO_WINDOW_SCOPE, { connection: connection(), status: status() });
    expect(representativeStudioScope(win)).toBe(STUDIO_WINDOW_SCOPE);
    entries.set(tabScope(ref("t2")), { connection: connection(), status: status() });
    expect(representativeStudioScope(win)).toBe(tabScope(ref("t2")));
  });
});

describe("dispatchStudioAutomationRequest", () => {
  it("reports a closed, focused status when no Studio is mounted", async () => {
    const { win } = fakeWindow();
    await expect(dispatchStudioAutomationRequest(win, request({}))).resolves.toEqual({
      ok: true,
      result: closedStudioHostStatus(true),
    });
  });

  it("opens a document beside the shown thread and waits for the app", async () => {
    vi.useFakeTimers();
    const shown = ref("t1");
    const { win, register, calls, listeners } = fakeWindow({ shown });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", threadId: "t1", path: "art/logo.svg" }),
    );
    expect(calls).toEqual([
      ["selectApp", tabScope(shown), "vectorcraft"],
      [
        "openDocument",
        tabScope(shown),
        "vectorcraft",
        { environmentId: ENV, cwd: "/ws/t1", relativePath: "art/logo.svg" },
      ],
      ["showStudio", shown, tabScope(shown)],
    ]);
    // A stale app does not count; the requested one with its bridge does.
    register(tabScope(shown), { connection: connection(), status: status() });
    const ready = status({ appId: "vectorcraft", documentPath: "art/logo.svg" });
    register(tabScope(shown), { connection: connection(), status: ready });
    await expect(pending).resolves.toEqual({ ok: true, result: { ...ready, focused: true } });
    expect(listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the page API that starts after the app's file bridge", async () => {
    const shown = ref("t1");
    const { win, register } = fakeWindow({ shown });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", threadId: "t1", appId: "vectorcraft" }),
    );
    const bridged = status({ appId: "vectorcraft" });
    register(tabScope(shown), { connection: connection(), status: bridged, apiSettled: false });
    await Promise.resolve();
    await Promise.resolve();
    const started = { ...bridged, api: true };
    register(tabScope(shown), { connection: connection(), status: started, apiSettled: true });
    await expect(pending).resolves.toEqual({ ok: true, result: { ...started, focused: true } });
  });

  it("never replaces a document with unsaved changes", async () => {
    const shown = ref("t1");
    const { win, register, calls } = fakeWindow({ shown });
    register(tabScope(shown), {
      connection: connection(),
      status: status({ appId: "vectorcraft", documentPath: "art/a.svg", dirty: true }),
    });
    const answer = await dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", threadId: "t1", path: "art/logo.svg" }),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("adds a Studio tab when the shown thread has none", async () => {
    vi.useFakeTimers();
    const shown = ref("t1");
    const { win, calls } = fakeWindow({ shown, tabs: [] });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "photocraft", timeoutMs: 1_000 }),
    );
    const added = `${scopedThreadKey(shown)}::studio:new`;
    expect(calls).toEqual([
      ["selectApp", added, "photocraft"],
      ["showStudio", shown, added],
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
  });

  it("refuses a path when the thread's workspace is unknown", async () => {
    const { win, calls } = fakeWindow({ shown: ref("t1") });
    await expect(
      dispatchStudioAutomationRequest(
        win,
        request({ operation: "open", threadId: "t-root", path: "a.png" }),
      ),
    ).resolves.toEqual({
      ok: false,
      error: "This Hub window can't find the thread's workspace to open a.png.",
    });
    expect(calls).toEqual([]);
  });

  it("opens in the Studio window and fails at the deadline when the app never loads", async () => {
    vi.useFakeTimers();
    const { win, calls } = fakeWindow({ studioWindow: true });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "soundcraft", timeoutMs: 2_000 }),
    );
    expect(calls).toEqual([
      ["selectApp", STUDIO_WINDOW_SCOPE, "soundcraft"],
      ["showStudio", null, STUDIO_WINDOW_SCOPE],
    ]);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toEqual({
      ok: false,
      error: "SoundCraft didn't open in this Hub window within 2s.",
    });
  });

  it("refuses a path outside the project without touching the window", async () => {
    for (const path of ["/etc/a.png", "\\\\host\\a.png", "~/a.png", "D:\\a.png", "a/../../b.png"]) {
      const { win, calls } = fakeWindow({ shown: ref("t1") });
      await expect(
        dispatchStudioAutomationRequest(win, request({ operation: "open", threadId: "t1", path })),
      ).resolves.toEqual({
        ok: false,
        error: "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
      });
      expect(calls).toEqual([]);
    }
  });

  it("keeps the Studio window to the environment it was opened for", async () => {
    const { win, register, calls } = fakeWindow({
      studioWindow: true,
      studioWindowEnvironmentId: OTHER_ENV,
    });
    const call = vi.fn(async () => "secret");
    register(STUDIO_WINDOW_SCOPE, {
      connection: connection(call),
      status: status({ documentPath: "private/plan.fig" }),
    });

    expect(representativeStudioScope(win)).toBeNull();
    await expect(dispatchStudioAutomationRequest(win, request({}))).resolves.toEqual({
      ok: true,
      result: closedStudioHostStatus(true),
    });
    await expect(
      dispatchStudioAutomationRequest(win, request({ operation: "request", method: "read" })),
    ).resolves.toEqual({
      ok: false,
      error: "Studio isn't open in this Hub window. Open it first.",
    });
    const opened = await dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "figcraft" }),
    );
    expect(opened.ok).toBe(false);
    expect(call).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("answers for a thread's panel only to that thread's environment", async () => {
    const { win, register } = fakeWindow({ shown: ref("t1", OTHER_ENV) });
    const call = vi.fn(async () => "secret");
    register(scopedThreadKey(ref("t1", OTHER_ENV)), {
      connection: connection(call),
      status: status(),
    });
    await expect(
      dispatchStudioAutomationRequest(
        win,
        request({ operation: "request", threadId: "t1", method: "read" }),
      ),
    ).resolves.toEqual({
      ok: false,
      error: "Studio isn't open in this Hub window. Open it first.",
    });
    expect(call).not.toHaveBeenCalled();
  });

  it("refuses to open when the window shows no thread of the environment", async () => {
    const { win } = fakeWindow({ shown: ref("t1", OTHER_ENV) });
    const result = await dispatchStudioAutomationRequest(win, request({ operation: "open" }));
    expect(result.ok).toBe(false);
  });

  it("runs a request against the thread's Studio and reports the app's error", async () => {
    const { win, register } = fakeWindow({ shown: ref("t2") });
    const call = vi.fn(async (method: string) => {
      if (method === "bad") throw new Error("Unknown method bad");
      return { done: method };
    });
    register(tabScope(ref("t1")), { connection: connection(call), status: status() });
    register(tabScope(ref("t2")), { connection: connection(), status: status() });
    const params = { command: "shape.rect", params: {} };
    await expect(
      dispatchStudioAutomationRequest(
        win,
        request({ operation: "request", threadId: "t1", method: "engine.execute", params }),
      ),
    ).resolves.toEqual({ ok: true, result: { done: "engine.execute" } });
    expect(call).toHaveBeenCalledWith("engine.execute", params, 5_000);
    await expect(
      dispatchStudioAutomationRequest(
        win,
        request({ operation: "request", threadId: "t1", method: "bad" }),
      ),
    ).resolves.toEqual({ ok: false, error: "Unknown method bad" });
  });

  describe("agent cursor", () => {
    const FRAMES: Record<string, StudioFrameGrid> = {
      blank: { width: 4, height: 2, data: new Uint8ClampedArray(32).fill(255) },
      // The left half turns black: a change centred at a quarter of the width.
      drawn: {
        width: 4,
        height: 2,
        data: new Uint8ClampedArray([
          0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0,
          255, 255, 255, 255, 255, 255, 255, 255, 255,
        ]),
      },
    };

    /** An app whose `draw` command changes the screen; `screenshot` answers when `release` says. */
    function cursorSetup(options: { slowScreenshots?: boolean } = {}) {
      vi.useFakeTimers();
      const { win: fake, register } = fakeWindow({ shown: ref("t1") });
      const captures = createStudioAgentCursorCaptures({
        decode: async (png) => FRAMES[png] ?? null,
      });
      const win = { ...fake, agentCursor: captures.request };
      const clicks: Array<{ x: number; y: number }> = [];
      let visible = true;
      captures.register(tabScope(ref("t1")), {
        visibleSize: () => (visible ? { width: 800, height: 400 } : null),
        clickAt: (point) => clicks.push(point),
      });
      let screen = "blank";
      const pending: Array<() => void> = [];
      const log: string[] = [];
      const call = vi.fn(async (method: string, params: unknown) => {
        log.push(method);
        if (method === "ui.screenshot") {
          const shot = { base64: screen };
          if (!options.slowScreenshots) return shot;
          return new Promise((resolve) => pending.push(() => resolve(shot)));
        }
        if (method === "engine.execute") {
          const command = (params as { readonly command: string }).command;
          if (command === "draw") screen = "drawn";
        }
        return { done: method };
      });
      const load = () =>
        register(tabScope(ref("t1")), {
          connection: connection(call),
          status: status({ api: true }),
        });
      load();
      const run = (method: string, command?: string) =>
        dispatchStudioAutomationRequest(
          win,
          request({
            operation: "request",
            threadId: "t1",
            method,
            ...(command === undefined ? {} : { params: { command } }),
          }),
        );
      return {
        run,
        clicks,
        log,
        pending,

        hide: () => (visible = false),
        reload: load,
      };
    }

    it("leaves reads alone and clicks where a command changed the app, after its response", async () => {
      const { run, clicks, log, reload } = cursorSetup();
      for (const read of ["engine.commands", "document.inspect", "ui.inspect", "ui.screenshot"]) {
        await run(read);
      }
      await vi.runAllTimersAsync();
      // The first request takes the baseline in the background; reads never move the cursor.
      expect(log).toEqual([
        "ui.screenshot",
        "engine.commands",
        "document.inspect",
        "ui.inspect",
        "ui.screenshot",
      ]);
      expect(clicks).toEqual([]);

      // The baseline is the "before", whatever its age: nothing runs ahead of the command.
      log.length = 0;
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(run("engine.execute", "draw")).resolves.toMatchObject({ ok: true });
      // The response is back before the "after" capture even starts.
      expect(log).toEqual(["engine.execute"]);
      expect(clicks).toEqual([]);
      await vi.runAllTimersAsync();
      expect(log).toEqual(["engine.execute", "ui.screenshot"]);
      expect(clicks).toEqual([{ x: 200, y: 200 }]);

      // The last "after" is the next "before"; a command that changes nothing never clicks.
      log.length = 0;
      await run("engine.execute", "select");
      await vi.runAllTimersAsync();
      expect(log).toEqual(["engine.execute", "ui.screenshot"]);
      expect(clicks).toHaveLength(1);

      // A reloaded app gets a new connection: its old frame no longer applies.
      reload();
      log.length = 0;
      await run("engine.execute", "select");
      await vi.runAllTimersAsync();
      expect(log).toEqual(["ui.screenshot", "engine.execute", "ui.screenshot"]);
    });

    it("holds a command with no frame yet up by at most the before-budget, and captures nothing while hidden", async () => {
      const { run, log, pending, hide } = cursorSetup({ slowScreenshots: true });
      const response = run("engine.execute", "draw");
      await vi.advanceTimersByTimeAsync(BEFORE_BUDGET_MS - 1);
      expect(log).toEqual(["ui.screenshot"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(log).toEqual(["ui.screenshot", "engine.execute"]);
      await expect(response).resolves.toMatchObject({ ok: true });
      for (const release of pending.splice(0)) release();
      await vi.runAllTimersAsync();

      hide();
      log.length = 0;
      await run("engine.execute", "draw");
      await vi.runAllTimersAsync();
      expect(log).toEqual(["engine.execute"]);
    });
  });

  it("answers rather than throws when nothing can take a request", async () => {
    const { win } = fakeWindow();
    await expect(
      dispatchStudioAutomationRequest(win, request({ operation: "request", method: "x" })),
    ).resolves.toEqual({
      ok: false,
      error: "Studio isn't open in this Hub window. Open it first.",
    });
    const throwing = {
      ...win,
      entries: () => {
        throw new Error("boom");
      },
    };
    await expect(dispatchStudioAutomationRequest(throwing, request({}))).resolves.toEqual({
      ok: false,
      error: "boom",
    });
  });

  describe("saveTo", () => {
    const run = (win: StudioAutomationWindow, saveTo: string) =>
      dispatchStudioAutomationRequest(
        win,
        request({
          operation: "request",
          threadId: "t1",
          method: "engine.execute",
          params: { command: "document.export" },
          saveTo,
        }),
      );
    const exported = { dataBase64: btoa("<svg/>"), bytes: 6, warnings: [] };

    it("writes the returned file into the calling thread's project once the user confirms", async () => {
      const saveFile = vi.fn<StudioAutomationWindow["saveFile"]>(async () => ({
        status: "saved",
      }));
      const { win, register } = fakeWindow({ shown: ref("t1"), saveFile });
      register(tabScope(ref("t1")), {
        connection: connection(async () => exported),
        status: status(),
      });
      await expect(run(win, "art/logo.svg")).resolves.toEqual({
        ok: true,
        result: {
          result: { dataBase64: "[6 bytes, saved to art/logo.svg]", bytes: 6, warnings: [] },
          saveTo: { status: "saved", path: "art/logo.svg", bytes: 6 },
        },
      });
      expect(saveFile).toHaveBeenCalledOnce();
      const [scope, file] = saveFile.mock.calls[0]!;
      expect(scope).toBe(tabScope(ref("t1")));
      expect(file.cwd).toBe("/ws/t1");
      expect(file.relativePath).toBe("art/logo.svg");
      expect(new TextDecoder().decode(file.bytes)).toBe("<svg/>");
    });

    it("reports a declined save and keeps the data out of the result", async () => {
      const { win, register } = fakeWindow({
        shown: ref("t1"),
        saveFile: async () => ({ status: "declined" }),
      });
      register(tabScope(ref("t1")), {
        connection: connection(async () => exported),
        status: status(),
      });
      await expect(run(win, "logo.svg")).resolves.toEqual({
        ok: true,
        result: {
          result: { dataBase64: "[6 bytes, not saved]", bytes: 6, warnings: [] },
          saveTo: { status: "declined", path: "logo.svg" },
        },
      });
    });

    it("reports a command that returned no file, without asking the user", async () => {
      const saveFile = vi.fn<StudioAutomationWindow["saveFile"]>();
      const { win, register } = fakeWindow({ shown: ref("t1"), saveFile });
      register(tabScope(ref("t1")), {
        connection: connection(async () => ({ saved: false })),
        status: status(),
      });
      await expect(run(win, "logo.svg")).resolves.toEqual({
        ok: true,
        result: { result: { saved: false }, saveTo: { status: "no-data" } },
      });
      expect(saveFile).not.toHaveBeenCalled();
    });

    it("refuses a path outside the project before running the command", async () => {
      const call = vi.fn(async () => exported);
      const { win, register } = fakeWindow({ shown: ref("t1") });
      register(tabScope(ref("t1")), { connection: connection(call), status: status() });
      const result = await run(win, "../logo.svg");
      expect(result.ok).toBe(false);
      expect(call).not.toHaveBeenCalled();
    });
  });
});
