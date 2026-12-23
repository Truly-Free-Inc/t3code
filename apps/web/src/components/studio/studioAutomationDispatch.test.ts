import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ScopedThreadRef,
  StudioAutomationRequest,
  ThreadId,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchStudioAutomationRequest,
  type StudioAutomationWindow,
  type StudioWindowTab,
} from "./studioAutomationDispatch";
import {
  emitStudioAgentCursor,
  subscribeStudioAgentCursor,
  type StudioAgentCursorEvent,
} from "./studioAgentCursorEvents";
import type { StudioConnectionEntry, StudioFrameStatus } from "./studioConnections";
import type { StudioHostConnection } from "./studioHost";

const ENV = "env-a" as EnvironmentId;
const OTHER_ENV = "env-b" as EnvironmentId;
const ref = (threadId: string, environmentId = ENV): ScopedThreadRef => ({
  environmentId,
  threadId: threadId as ThreadId,
});

const status = (overrides: Partial<StudioFrameStatus> = {}): StudioFrameStatus => ({
  appId: "photocraft",
  documentPath: null,
  dirty: false,
  files: true,
  api: false,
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

/** A thread's own Studio tab in these fakes. */
const tabScope = (thread: ScopedThreadRef) => `${scopedThreadKey(thread)}::studio:tab`;

const ownTab = (threadId: string, sharedWith: readonly string[] = []): StudioWindowTab => ({
  scope: tabScope(ref(threadId)),
  tabId: "studio:tab",
  owner: ref(threadId),
  sharedWith,
});

function fakeWindow(
  options: {
    tabs?: ReadonlyArray<StudioWindowTab>;
    saveFile?: StudioAutomationWindow["saveFile"];
  } = {},
) {
  const entries = new Map<string, StudioConnectionEntry>();
  const listeners = new Set<() => void>();
  const calls: Array<[string, ...unknown[]]> = [];
  let tabs = options.tabs ?? [];
  const win: StudioAutomationWindow = {
    environmentId: ENV,
    entries: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    focused: () => true,
    tabs: () => tabs,
    workspaceRoot: (thread) => (thread.threadId === "t-root" ? null : `/ws/${thread.threadId}`),
    selectApp: (...args) => calls.push(["selectApp", ...args]),
    openDocument: (...args) => calls.push(["openDocument", ...args]),
    studioTabScope: (thread, _appId, owned) =>
      tabs.find(
        (tab) =>
          tab.owner.threadId === thread.threadId ||
          (owned !== true && tab.sharedWith.includes(thread.threadId)),
      )?.scope ?? null,
    newStudioTabScope: (thread) => `${scopedThreadKey(thread)}::studio:new`,
    showStudio: (...args) => calls.push(["showStudio", ...args]),
    agentCursor: (...args) => calls.push(["agentCursor", ...args]),
    saveFile: options.saveFile ?? (async () => ({ status: "saved" })),
  };
  const register = (scope: string, entry: StudioConnectionEntry) => {
    entries.set(scope, entry);
    for (const listener of listeners) listener();
  };
  const setTabs = (next: ReadonlyArray<StudioWindowTab>) => {
    tabs = next;
  };
  return { win, entries, register, calls, listeners, setTabs };
}

const request = (overrides: Partial<StudioAutomationRequest>): StudioAutomationRequest => ({
  requestId: "r1",
  operation: "status",
  threadId: "t1",
  timeoutMs: 5_000,
  ...overrides,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("studio tab ownership", () => {
  it("never reaches another thread's unshared tab, and opens the caller's own instead", async () => {
    vi.useFakeTimers();
    const { win, register, calls } = fakeWindow({ tabs: [ownTab("t2")] });
    const call = vi.fn(async () => "t2's document");
    register(tabScope(ref("t2")), { connection: connection(call), status: status({ api: true }) });

    await expect(
      dispatchStudioAutomationRequest(win, request({ operation: "request", method: "read" })),
    ).resolves.toEqual({
      ok: false,
      error: "This thread has no Studio tab open in this Hub window. Call studio_open_app first.",
    });
    await expect(dispatchStudioAutomationRequest(win, request({}))).resolves.toEqual({
      ok: true,
      result: { focused: true, tabs: [] },
    });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "photocraft", timeoutMs: 1_000 }),
    );
    const added = `${scopedThreadKey(ref("t1"))}::studio:new`;
    expect(calls).toEqual([
      ["selectApp", added, "photocraft"],
      ["showStudio", ref("t1"), added],
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(call).not.toHaveBeenCalled();
  });

  it("lets both threads drive a shared tab until sharing stops", async () => {
    const shared = ownTab("t1", ["t2"]);
    const { win, register, setTabs } = fakeWindow({ tabs: [shared] });
    const call = vi.fn(async (method: string) => ({ done: method }));
    register(shared.scope, { connection: connection(call), status: status({ api: true }) });

    for (const threadId of ["t1", "t2"]) {
      await expect(
        dispatchStudioAutomationRequest(
          win,
          request({ operation: "request", threadId, method: "engine.commands" }),
        ),
      ).resolves.toEqual({ ok: true, result: { done: "engine.commands" } });
    }
    await expect(
      dispatchStudioAutomationRequest(win, request({ threadId: "t2" })),
    ).resolves.toEqual({
      ok: true,
      result: {
        focused: true,
        tabs: [
          {
            tabId: "studio:tab",
            ownerThreadId: "t1",
            sharedWith: ["t2"],
            ...status({ api: true }),
          },
        ],
      },
    });

    setTabs([{ ...shared, sharedWith: [] }]);
    await expect(
      dispatchStudioAutomationRequest(
        win,
        request({ operation: "request", threadId: "t2", method: "engine.commands" }),
      ),
    ).resolves.toMatchObject({ ok: false });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("opens a new document in the caller's own tab, never in a tab shared with it", async () => {
    vi.useFakeTimers();
    const shared = ownTab("t1", ["t2"]);
    const { win, calls } = fakeWindow({ tabs: [shared] });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", threadId: "t2", path: "a.png", timeoutMs: 1_000 }),
    );
    const added = `${scopedThreadKey(ref("t2"))}::studio:new`;
    expect(calls.map(([name, scope]) => [name, scope])).toEqual([
      ["selectApp", added],
      ["openDocument", added],
      ["showStudio", ref("t2")],
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
  });

  it("refuses a caller with no thread", async () => {
    const { win, calls } = fakeWindow({ tabs: [ownTab("t1")] });
    for (const operation of ["open", "request"] as const) {
      const answer = await dispatchStudioAutomationRequest(
        win,
        request({ operation, threadId: null, appId: "photocraft", method: "x" }),
      );
      expect(answer.ok).toBe(false);
    }
    expect(calls).toEqual([]);
  });
});

describe("dispatchStudioAutomationRequest", () => {
  it("reports no tabs, focused, when the thread has none running", async () => {
    const { win } = fakeWindow();
    await expect(dispatchStudioAutomationRequest(win, request({}))).resolves.toEqual({
      ok: true,
      result: { focused: true, tabs: [] },
    });
  });

  it("opens a document in the thread's tab and waits for the app", async () => {
    vi.useFakeTimers();
    const thread = ref("t1");
    const { win, register, calls, listeners } = fakeWindow({ tabs: [ownTab("t1")] });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", path: "art/logo.svg" }),
    );
    expect(calls).toEqual([
      ["selectApp", tabScope(thread), "vectorcraft"],
      [
        "openDocument",
        tabScope(thread),
        "vectorcraft",
        { environmentId: ENV, cwd: "/ws/t1", relativePath: "art/logo.svg" },
      ],
      ["showStudio", thread, tabScope(thread)],
    ]);
    // A stale app does not count; the requested one with its bridge does.
    register(tabScope(thread), { connection: connection(), status: status() });
    const ready = status({ appId: "vectorcraft", documentPath: "art/logo.svg" });
    register(tabScope(thread), { connection: connection(), status: ready });
    await expect(pending).resolves.toEqual({
      ok: true,
      result: { tabId: "studio:tab", ownerThreadId: "t1", sharedWith: [], ...ready },
    });
    expect(listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the page API that starts after the app's file bridge", async () => {
    const { win, register } = fakeWindow({ tabs: [ownTab("t1")] });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "vectorcraft" }),
    );
    const bridged = status({ appId: "vectorcraft" });
    register(tabScope(ref("t1")), { connection: connection(), status: bridged, apiSettled: false });
    await Promise.resolve();
    await Promise.resolve();
    const started = { ...bridged, api: true };
    register(tabScope(ref("t1")), { connection: connection(), status: started, apiSettled: true });
    await expect(pending).resolves.toMatchObject({ ok: true, result: started });
  });

  it("never replaces a document with unsaved changes", async () => {
    const { win, register, calls } = fakeWindow({ tabs: [ownTab("t1")] });
    register(tabScope(ref("t1")), {
      connection: connection(),
      status: status({ appId: "vectorcraft", documentPath: "art/a.svg", dirty: true }),
    });
    const answer = await dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", path: "art/logo.svg" }),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("refuses a path when the thread's workspace is unknown", async () => {
    const { win, calls } = fakeWindow();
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

  it("fails at the deadline when the app never loads", async () => {
    vi.useFakeTimers();
    const { win } = fakeWindow({ tabs: [ownTab("t1")] });
    const pending = dispatchStudioAutomationRequest(
      win,
      request({ operation: "open", appId: "soundcraft", timeoutMs: 2_000 }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toEqual({
      ok: false,
      error: "SoundCraft didn't open in this Hub window within 2s.",
    });
  });

  it("refuses a path outside the project without touching the window", async () => {
    for (const path of ["/etc/a.png", "\\\\host\\a.png", "~/a.png", "D:\\a.png", "a/../../b.png"]) {
      const { win, calls } = fakeWindow();
      await expect(
        dispatchStudioAutomationRequest(win, request({ operation: "open", path })),
      ).resolves.toEqual({
        ok: false,
        error: "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
      });
      expect(calls).toEqual([]);
    }
  });

  it("answers only for tabs of its own environment", async () => {
    const foreign: StudioWindowTab = {
      scope: tabScope(ref("t1", OTHER_ENV)),
      tabId: "studio:tab",
      owner: ref("t1", OTHER_ENV),
      sharedWith: [],
    };
    const { win, register } = fakeWindow({ tabs: [foreign] });
    const call = vi.fn(async () => "secret");
    register(foreign.scope, { connection: connection(call), status: status({ api: true }) });
    await expect(
      dispatchStudioAutomationRequest(win, request({ operation: "request", method: "read" })),
    ).resolves.toMatchObject({ ok: false });
    expect(call).not.toHaveBeenCalled();
  });

  it("runs a request against the thread's tab, reports the app's error, and drives only that tab's agent cursor", async () => {
    const { win: fake, register } = fakeWindow({ tabs: [ownTab("t1"), ownTab("t2")] });
    const win = { ...fake, agentCursor: emitStudioAgentCursor };
    const call = vi.fn(async (method: string, params: unknown) => {
      if (method === "bad") throw new Error("Unknown method bad");
      if (method === "engine.execute" && params === null) throw new Error("No command");
      return { done: method };
    });
    register(tabScope(ref("t1")), { connection: connection(call), status: status() });
    register(tabScope(ref("t2")), { connection: connection(), status: status() });
    const cursor: StudioAgentCursorEvent[] = [];
    const other: StudioAgentCursorEvent[] = [];
    const stop = [
      subscribeStudioAgentCursor(tabScope(ref("t1")), (event) => cursor.push(event)),
      subscribeStudioAgentCursor(tabScope(ref("t2")), (event) => other.push(event)),
    ];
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
    await dispatchStudioAutomationRequest(
      win,
      request({ operation: "request", threadId: "t1", method: "engine.execute", params: null }),
    );
    await dispatchStudioAutomationRequest(
      win,
      request({ operation: "request", threadId: "t1", method: "ui.inspect" }),
    );
    for (const unsubscribe of stop) unsubscribe();

    // Only a command that ran clicks; reads and failures just move there.
    expect(cursor.map(({ sequence: _, ...event }) => event)).toEqual([
      { type: "start", key: "command:shape.rect" },
      { type: "end", click: true },
      { type: "start", key: "method:bad" },
      { type: "end", click: false },
      { type: "start", key: "method:engine.execute" },
      { type: "end", click: false },
      { type: "start", key: "method:ui.inspect" },
      { type: "end", click: false },
    ]);
    expect(cursor.map((event) => event.sequence)).toEqual(
      cursor.map((event) => event.sequence).toSorted((a, b) => a - b),
    );
    expect(other).toEqual([]);
  });

  it("answers rather than throws", async () => {
    const { win } = fakeWindow();
    const throwing = {
      ...win,
      tabs: () => {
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
      const { win, register } = fakeWindow({ tabs: [ownTab("t1")], saveFile });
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
        tabs: [ownTab("t1")],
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
      const { win, register } = fakeWindow({ tabs: [ownTab("t1")], saveFile });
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
      const { win, register } = fakeWindow({ tabs: [ownTab("t1")] });
      register(tabScope(ref("t1")), { connection: connection(call), status: status() });
      const result = await run(win, "../logo.svg");
      expect(result.ok).toBe(false);
      expect(call).not.toHaveBeenCalled();
    });
  });
});
