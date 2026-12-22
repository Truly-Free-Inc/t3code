/* oxlint-disable t3code/no-untranslated-copy -- Errors here go to the calling agent, not to a person. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isStudioWorkspaceRelativePath,
  studioApp,
  studioAppForPath,
  studioTabReachableFrom,
  type EnvironmentId,
  type ScopedThreadRef,
  type StudioAppId,
  type StudioAutomationRequest,
  type StudioHostStatus,
  type StudioTabStatus,
  type ThreadId,
} from "@t3tools/contracts";

import type { StudioConnectionEntry, StudioFrameStatus } from "./studioConnections";
import { studioTabOwnerKey, type StudioDocument } from "./studioStore";

/** A Studio tab running in this window: its scope, its owner and who it is shared with. */
export interface StudioWindowTab {
  readonly scope: string;
  readonly tabId: string;
  readonly owner: ScopedThreadRef;
  /** Thread ids of the owner's environment whose panels also show the tab. */
  readonly sharedWith: ReadonlyArray<string>;
}

/** What one environment's host can see and do in this window. Everything is injected for tests. */
export interface StudioAutomationWindow {
  readonly environmentId: EnvironmentId;
  readonly entries: () => ReadonlyMap<string, StudioConnectionEntry>;
  readonly subscribe: (listener: () => void) => () => void;
  /** The window has focus and is visible. */
  readonly focused: () => boolean;
  /** Every Studio tab running in this window, on screen or not. */
  readonly tabs: () => ReadonlyArray<StudioWindowTab>;
  /** The thread's worktree, else its project's root; null while either is unknown. */
  readonly workspaceRoot: (ref: ScopedThreadRef) => string | null;
  readonly selectApp: (scope: string, appId: StudioAppId) => void;
  readonly openDocument: (scope: string, appId: StudioAppId, document: StudioDocument) => void;
  /**
   * The thread's Studio tab to use, one it owns or one shared with it: its selected one, else the
   * most recent (showing `appId` first). `owned` leaves out tabs shared with it.
   */
  readonly studioTabScope: (
    thread: ScopedThreadRef,
    appId?: StudioAppId,
    owned?: boolean,
  ) => string | null;
  /** The scope a new Studio tab owned by the thread will have once `showStudio` adds it. */
  readonly newStudioTabScope: (thread: ScopedThreadRef) => string;
  /**
   * Shows `scope`'s tab in the thread's panel, adding it if needed, and starts its app in this
   * window whether or not the thread is on screen.
   */
  readonly showStudio: (thread: ScopedThreadRef, scope: string) => void;
}

export type StudioAutomationResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string };

const NO_FRAME: StudioFrameStatus = {
  appId: null,
  documentPath: null,
  dirty: false,
  files: false,
  api: false,
};

const threadRef = (environmentId: EnvironmentId, threadId: string): ScopedThreadRef => ({
  environmentId,
  threadId: threadId as ThreadId,
});

/** This environment's tabs; another environment's tab answers only to its own. */
const environmentTabs = (win: StudioAutomationWindow) =>
  win.tabs().filter((tab) => tab.owner.environmentId === win.environmentId);

const tabStatus = (win: StudioAutomationWindow, tab: StudioWindowTab): StudioTabStatus => ({
  tabId: tab.tabId,
  ownerThreadId: tab.owner.threadId,
  sharedWith: tab.sharedWith,
  ...(win.entries().get(tab.scope)?.status ?? NO_FRAME),
});

/** Every tab of this environment the window runs, for the broker to route by thread. */
export const windowStudioStatus = (win: StudioAutomationWindow): StudioHostStatus => ({
  focused: win.focused(),
  tabs: environmentTabs(win).map((tab) => tabStatus(win, tab)),
});

/** The tab at `scope` when `threadId` may drive it. */
const reachableTab = (win: StudioAutomationWindow, scope: string | null, threadId: string) => {
  if (scope === null) return null;
  const tab = environmentTabs(win).find((candidate) => candidate.scope === scope);
  return tab && studioTabReachableFrom(tabStatus(win, tab), threadId) ? tab : null;
};

const NO_THREAD_ERROR = "Studio tabs belong to threads; call Studio tools from a thread.";
const NO_TAB_ERROR =
  "This thread has no Studio tab open in this Hub window. Call studio_open_app first.";

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message
    ? error.message
    : typeof error === "string" && error
      ? error
      : fallback;

/** Resolves with the first non-null `check()`, re-checked on registry changes, or null at the deadline. */
function waitForEntry<T>(
  win: StudioAutomationWindow,
  check: () => T | null,
  timeoutMs: number,
): Promise<T | null> {
  const now = check();
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | null) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timer);
      resolve(value);
    };
    const unsubscribe = win.subscribe(() => {
      const value = check();
      if (value !== null) finish(value);
    });
    const timer = setTimeout(() => finish(null), Math.max(0, timeoutMs));
  });
}

async function open(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  if (request.threadId === null) return { ok: false, error: NO_THREAD_ERROR };
  const path = request.path;
  if (path !== undefined && !isStudioWorkspaceRelativePath(path)) {
    return {
      ok: false,
      error: "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
    };
  }
  const thread = threadRef(win.environmentId, request.threadId);
  const appId = request.appId ?? (path === undefined ? undefined : studioAppForPath(path)?.id);
  const replacesIn = (scope: string | null) =>
    scope !== null &&
    (path !== undefined ||
      (appId !== undefined && win.entries().get(scope)?.status.appId !== appId));
  // A tab shared with the caller shows another thread's work: the caller may drive it, but a new
  // document or app goes to a tab of its own.
  const chosen = win.studioTabScope(thread, appId);
  const shared = chosen !== null && studioTabOwnerKey(chosen) !== scopedThreadKey(thread);
  const scope =
    (shared && replacesIn(chosen) ? win.studioTabScope(thread, appId, true) : chosen) ??
    win.newStudioTabScope(thread);
  const current = win.entries().get(scope)?.status;
  // An agent never discards the user's unsaved work; the user saves or discards it first.
  if (replacesIn(scope) && current?.dirty === true) {
    return {
      ok: false,
      error:
        "That Studio tab has unsaved changes. Ask the user to save or discard them, then call studio_open_app again.",
    };
  }
  if (path !== undefined) {
    if (appId === undefined) return { ok: false, error: `No Studio app opens ${path}.` };
    const cwd = win.workspaceRoot(thread);
    if (cwd === null) {
      return {
        ok: false,
        error: `This Hub window can't find the thread's workspace to open ${path}.`,
      };
    }
    win.selectApp(scope, appId);
    win.openDocument(scope, appId, {
      environmentId: win.environmentId,
      cwd,
      relativePath: path,
    });
  } else if (appId !== undefined) {
    win.selectApp(scope, appId);
  }
  win.showStudio(thread, scope);

  const matchesApp = (status: StudioFrameStatus) =>
    status.appId !== null && (appId === undefined || status.appId === appId);
  const result = () => {
    const tab = reachableTab(win, scope, thread.threadId);
    return tab === null ? null : tabStatus(win, tab);
  };
  const ready = await waitForEntry(
    win,
    () => {
      const entry = win.entries().get(scope);
      const { status } = entry ?? {};
      return entry &&
        status &&
        matchesApp(status) &&
        (status.api || (status.files && entry.apiSettled !== false))
        ? entry
        : null;
    },
    request.timeoutMs,
  );
  const loaded = win.entries().get(scope);
  // The app loaded but has neither bridge nor page API yet: report what it shows.
  const opened = ready || (loaded && matchesApp(loaded.status)) ? result() : null;
  if (opened) return { ok: true, result: opened };
  const name = appId === undefined ? "Studio" : studioApp(appId).name;
  return {
    ok: false,
    error: `${name} didn't open in this Hub window within ${Math.round(request.timeoutMs / 1000)}s.`,
  };
}

async function callApp(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  if (request.threadId === null) return { ok: false, error: NO_THREAD_ERROR };
  if (!request.method) return { ok: false, error: "Name the app method to call." };
  const thread = threadRef(win.environmentId, request.threadId);
  const tab = reachableTab(win, win.studioTabScope(thread), thread.threadId);
  const entry = tab === null ? undefined : win.entries().get(tab.scope);
  if (!entry) return { ok: false, error: NO_TAB_ERROR };
  try {
    const result = await entry.connection.request(
      request.method,
      request.params,
      request.timeoutMs,
    );
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: errorMessage(error, "The app refused the request.") };
  }
}

/** The tabs `threadId` may drive, as the agent's status. */
const threadStatus = (win: StudioAutomationWindow, threadId: string | null): StudioHostStatus => {
  const status = windowStudioStatus(win);
  return {
    focused: status.focused,
    tabs:
      threadId === null ? [] : status.tabs.filter((tab) => studioTabReachableFrom(tab, threadId)),
  };
};

/** Runs one broker request against this window's Studio tabs. Never rejects. */
export async function dispatchStudioAutomationRequest(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  try {
    switch (request.operation) {
      case "status":
        return { ok: true, result: threadStatus(win, request.threadId) };
      case "open":
        return await open(win, request);
      case "request":
        return await callApp(win, request);
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error, "Studio couldn't run the request.") };
  }
}
