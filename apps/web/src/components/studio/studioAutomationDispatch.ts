/* oxlint-disable t3code/no-untranslated-copy -- Errors here go to the calling agent, not to a person. */
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isStudioWorkspaceRelativePath,
  studioApp,
  studioAppForPath,
  type EnvironmentId,
  type ScopedThreadRef,
  type StudioAppId,
  type StudioAutomationRequest,
  type StudioHostStatus,
  type StudioSaveToOutcome,
  type StudioSaveToReply,
  type ThreadId,
} from "@t3tools/contracts";

import type { StudioAgentCursorCommand, StudioAppConnection } from "./studioAgentCursorCapture";
import type { StudioConnectionEntry } from "./studioConnections";
import type { StudioWrite } from "./studioDocumentLogic";
import { isStudioWindowScope, type StudioDocument } from "./studioStore";

/** What one environment's host can see and do in this window. Everything is injected for tests. */
export interface StudioAutomationWindow {
  readonly environmentId: EnvironmentId;
  readonly entries: () => ReadonlyMap<string, StudioConnectionEntry>;
  readonly subscribe: (listener: () => void) => () => void;
  /** The window has focus and is visible. */
  readonly focused: () => boolean;
  /** The thread whose chat this window's route shows, if any. */
  readonly shownThread: () => ScopedThreadRef | null;
  /** This is the dedicated Studio window. */
  readonly isStudioWindow: () => boolean;
  /** The environment the dedicated Studio window was opened for, the only one it answers. */
  readonly studioWindowEnvironmentId: () => string | null;
  /** This page's own dedicated-window scope (`studio-window:<id>`), or null outside one. */
  readonly studioWindowScope: () => string | null;
  /** The thread's worktree, else its project's root; null while either is unknown. */
  readonly workspaceRoot: (ref: ScopedThreadRef) => string | null;
  readonly selectApp: (scope: string, appId: StudioAppId) => void;
  readonly openDocument: (scope: string, appId: StudioAppId, document: StudioDocument) => void;
  /** The thread's Studio tab to use: its selected one, else the most recent (showing `appId` first). */
  readonly studioTabScope: (thread: ScopedThreadRef, appId?: StudioAppId) => string | null;
  /** The scope a new Studio tab of the thread will have once `showStudio` adds it. */
  readonly newStudioTabScope: (thread: ScopedThreadRef) => string;
  /** Shows `scope`'s Studio tab beside the thread, adding it if needed; nothing for the Studio window. */
  readonly showStudio: (thread: ScopedThreadRef | null, scope: string) => void;
  /** The agent cursor's captures for a request in `scope`, or null when nothing shows it. */
  readonly agentCursor: (
    scope: string,
    connection: StudioAppConnection,
  ) => StudioAgentCursorCommand | null;
  /**
   * Writes a file through `scope`'s save flow, asking the user first, as an app's export does.
   * Nothing is written once `signal` aborts, even if the user confirms after.
   */
  readonly saveFile: (
    scope: string,
    file: {
      readonly cwd: string;
      readonly relativePath: string;
      readonly bytes: ArrayBuffer;
      readonly signal?: AbortSignal;
    },
  ) => Promise<StudioFileWriteOutcome>;
}

export type StudioFileWriteOutcome =
  | { readonly status: "saved" }
  | { readonly status: "declined" }
  | { readonly status: "failed"; readonly reason: string };

export type StudioAutomationResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string };

/** A failed write as a sentence for an agent; the panel shows its own translated notices. */
export function studioWriteFailureReason(
  failure: Extract<StudioWrite, { status: "failed" }>,
): string {
  switch (failure.cause) {
    case "late":
      return "The call timed out before the user answered, so nothing was written.";
    case "offline":
      return "The environment is not connected.";
    case "bad-url":
      return "The environment returned an invalid save URL.";
    case "server":
      return failure.detail ? `${failure.detail}.` : "The save failed.";
  }
}

export const closedStudioHostStatus = (focused: boolean): StudioHostStatus => ({
  open: false,
  focused,
  threadId: null,
  appId: null,
  documentPath: null,
  dirty: false,
  files: false,
  api: false,
});

const threadRef = (environmentId: EnvironmentId, threadId: string): ScopedThreadRef => ({
  environmentId,
  threadId: threadId as ThreadId,
});

const ownsStudioWindow = (win: StudioAutomationWindow) =>
  win.studioWindowEnvironmentId() === win.environmentId;

/**
 * The Studio that best represents this window to one environment: the routed thread's, then the
 * dedicated window's, then the most recently mounted. A thread's Studio belongs only to its
 * thread's environment, and the dedicated window only to the environment it was opened for.
 */
export function representativeStudioScope(win: StudioAutomationWindow): string | null {
  const scopes = [...win.entries().keys()].filter((scope) =>
    isStudioWindowScope(scope)
      ? ownsStudioWindow(win)
      : parseScopedThreadKey(scope)?.environmentId === win.environmentId,
  );
  const shown = win.shownThread();
  if (shown && shown.environmentId === win.environmentId) {
    const shownScope = win.studioTabScope(shown);
    if (shownScope !== null && scopes.includes(shownScope)) return shownScope;
  }
  const windowScope = scopes.find(isStudioWindowScope);
  if (windowScope !== undefined) return windowScope;
  return scopes.at(-1) ?? null;
}

const statusOf = (win: StudioAutomationWindow, scope: string | null): StudioHostStatus => {
  const entry = scope === null ? undefined : win.entries().get(scope);
  return entry
    ? { ...entry.status, focused: win.focused() }
    : closedStudioHostStatus(win.focused());
};

export const windowStudioStatus = (win: StudioAutomationWindow): StudioHostStatus =>
  statusOf(win, representativeStudioScope(win));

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

interface OpenTarget {
  readonly scope: string;
  readonly thread: ScopedThreadRef | null;
  /** The thread whose workspace `path` is relative to. */
  readonly workspaceThread: ScopedThreadRef | null;
}

function resolveOpenTarget(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): OpenTarget | null {
  const requested =
    request.threadId === null ? null : threadRef(win.environmentId, request.threadId);
  if (win.isStudioWindow()) {
    const scope = win.studioWindowScope();
    if (!ownsStudioWindow(win) || scope === null) return null;
    return { scope, thread: null, workspaceThread: requested };
  }
  const shown = win.shownThread();
  if (shown === null || shown.environmentId !== win.environmentId) return null;
  // Another thread of the environment: Studio opens beside the chat the window shows, where the
  // user can see it, with the calling thread's files.
  const appId =
    request.appId ?? (request.path === undefined ? undefined : studioAppForPath(request.path)?.id);
  const scope = win.studioTabScope(shown, appId) ?? win.newStudioTabScope(shown);
  return { scope, thread: shown, workspaceThread: requested ?? shown };
}

async function open(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  const path = request.path;
  if (path !== undefined && !isStudioWorkspaceRelativePath(path)) {
    return {
      ok: false,
      error: "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
    };
  }
  const target = resolveOpenTarget(win, request);
  if (target === null) {
    return {
      ok: false,
      error: "This Hub window doesn't show a thread of this environment, so it can't open Studio.",
    };
  }
  const appId = request.appId ?? (path === undefined ? undefined : studioAppForPath(path)?.id);
  const current = win.entries().get(target.scope)?.status;
  const replaces = path !== undefined || (appId !== undefined && current?.appId !== appId);
  // An agent never discards the user's unsaved work; the user saves or discards it first.
  if (replaces && current?.dirty === true) {
    return {
      ok: false,
      error:
        "That Studio has unsaved changes. Ask the user to save or discard them, then call studio_open_app again.",
    };
  }
  if (path !== undefined) {
    if (appId === undefined) return { ok: false, error: `No Studio app opens ${path}.` };
    const cwd = target.workspaceThread ? win.workspaceRoot(target.workspaceThread) : null;
    if (cwd === null) {
      return {
        ok: false,
        error: `This Hub window can't find the thread's workspace to open ${path}.`,
      };
    }
    win.selectApp(target.scope, appId);
    win.openDocument(target.scope, appId, {
      environmentId: win.environmentId,
      cwd,
      relativePath: path,
    });
  } else if (appId !== undefined) {
    win.selectApp(target.scope, appId);
  }
  win.showStudio(target.thread, target.scope);

  const matchesApp = (status: StudioHostStatus) =>
    status.appId !== null && (appId === undefined || status.appId === appId);
  const ready = await waitForEntry(
    win,
    () => {
      const entry = win.entries().get(target.scope);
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
  if (ready) {
    primeAgentCursor(win, target.scope);
    return { ok: true, result: statusOf(win, target.scope) };
  }
  // The app loaded but has neither bridge nor page API yet: report what it shows.
  const loaded = win.entries().get(target.scope);
  if (loaded && matchesApp(loaded.status)) {
    return { ok: true, result: statusOf(win, target.scope) };
  }
  const name = appId === undefined ? "Studio" : studioApp(appId).name;
  return {
    ok: false,
    error: `${name} didn't open in this Hub window within ${Math.round(request.timeoutMs / 1000)}s.`,
  };
}

/**
 * The file a command returned as base64 `dataBase64`, as exports do; `null` bytes when that isn't
 * base64. Text `data` is left alone: some results carry base64 under it, and text reaches the agent.
 */
function returnedFile(result: unknown): { readonly bytes: ArrayBuffer | null } | null {
  if (typeof result !== "object" || result === null) return null;
  const data = (result as Record<string, unknown>).dataBase64;
  if (typeof data !== "string") return null;
  try {
    const binary = atob(data.replace(/^data:[^,]*;base64,/u, ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return { bytes: bytes.buffer };
  } catch {
    return { bytes: null };
  }
}

async function saveReturnedFile(
  win: StudioAutomationWindow,
  scope: string,
  cwd: string,
  path: string,
  result: unknown,
  signal: AbortSignal,
): Promise<StudioSaveToReply> {
  const file = returnedFile(result);
  if (file === null) return { result, saveTo: { status: "no-data" } };
  let saveTo: StudioSaveToOutcome;
  if (file.bytes === null) {
    saveTo = { status: "failed", path, reason: "dataBase64 isn't valid base64." };
  } else {
    const written = await win.saveFile(scope, {
      cwd,
      relativePath: path,
      bytes: file.bytes,
      signal,
    });
    saveTo =
      written.status === "saved"
        ? { status: "saved", path, bytes: file.bytes.byteLength }
        : written.status === "declined"
          ? { status: "declined", path }
          : { status: "failed", path, reason: written.reason };
  }
  // The agent can't use the bytes, and they would flood its context.
  const size = file.bytes === null ? "" : `${file.bytes.byteLength} bytes, `;
  const marker = saveTo.status === "saved" ? `[${size}saved to ${path}]` : `[${size}not saved]`;
  return { result: { ...(result as object), dataBase64: marker }, saveTo };
}

/** Takes the cursor's baseline frame of `scope` in the background, if it has none yet. */
function primeAgentCursor(win: StudioAutomationWindow, scope: string | null): void {
  const entry = scope === null ? undefined : win.entries().get(scope);
  if (scope !== null && entry?.status.api === true)
    win.agentCursor(scope, entry.connection)?.prime();
}

async function callApp(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  if (!request.method) return { ok: false, error: "Name the app method to call." };
  const saveTo = request.saveTo;
  if (saveTo !== undefined && !isStudioWorkspaceRelativePath(saveTo)) {
    return {
      ok: false,
      error: "saveTo takes a path relative to the project, such as assets/logo.svg.",
    };
  }
  const requestedScope =
    request.threadId === null
      ? null
      : win.studioTabScope(threadRef(win.environmentId, request.threadId));
  const scope =
    requestedScope !== null && win.entries().has(requestedScope)
      ? requestedScope
      : representativeStudioScope(win);
  const entry = scope === null ? undefined : win.entries().get(scope);
  if (!entry || scope === null) {
    return { ok: false, error: "Studio isn't open in this Hub window. Open it first." };
  }
  const shown = win.shownThread();
  const workspaceThread =
    request.threadId !== null
      ? threadRef(win.environmentId, request.threadId)
      : shown?.environmentId === win.environmentId
        ? shown
        : null;
  const cwd = workspaceThread === null ? null : win.workspaceRoot(workspaceThread);
  // Checked before the command runs: commands are not idempotent, so a bad saveTo must not run one.
  if (saveTo !== undefined && cwd === null) {
    return {
      ok: false,
      error: `This Hub window can't find the thread's workspace to save ${saveTo}. Nothing ran.`,
    };
  }
  // Only commands move the cursor, to where the app visibly changed. Any request takes a
  // baseline in the background, so a command rarely waits for its "before" frame.
  const cursor = win.agentCursor(scope, entry.connection);
  const isCommand = request.method === "engine.execute";
  if (!isCommand) cursor?.prime();
  const before = isCommand && cursor !== null ? await cursor.before() : null;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.max(0, request.timeoutMs));
  try {
    let result: unknown;
    try {
      result = await entry.connection.request(request.method, request.params, request.timeoutMs);
    } catch (error) {
      return { ok: false, error: errorMessage(error, "The app refused the request.") };
    }
    // Compared after the response, never before it; not after a save prompt the user may sit on.
    if (isCommand) cursor?.after(before);
    if (saveTo === undefined || cwd === null) return { ok: true, result };
    return {
      ok: true,
      result: await saveReturnedFile(win, scope, cwd, saveTo, result, deadline.signal),
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error, "Studio couldn't save the file.") };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one broker request against this window's Studio. Never rejects. */
export async function dispatchStudioAutomationRequest(
  win: StudioAutomationWindow,
  request: StudioAutomationRequest,
): Promise<StudioAutomationResponse> {
  try {
    switch (request.operation) {
      case "status":
        primeAgentCursor(win, representativeStudioScope(win));
        return { ok: true, result: windowStudioStatus(win) };
      case "open":
        return await open(win, request);
      case "request":
        return await callApp(win, request);
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error, "Studio couldn't run the request.") };
  }
}
