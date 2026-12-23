import { RegistryContext } from "@effect/atom-react";
import { parseScopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createStudioAutomationAtoms } from "@t3tools/client-runtime/state/studioAutomation";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ScopedThreadRef,
  StudioAutomationRequest,
  StudioAutomationStreamEvent,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useRef, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useRightPanelStore } from "~/rightPanelStore";
import { studioTabSharedWith } from "~/rightPanelStudioSharing.logic";
import { readProject, readThreadShell } from "~/state/entities";

import {
  dispatchStudioAutomationRequest,
  windowStudioStatus,
  type StudioAutomationWindow,
  type StudioWindowTab,
} from "./studioAutomationDispatch";
import { studioAgentCursorCaptures } from "./studioAgentCursorCapture";
import {
  studioConnections,
  studioFileReader,
  studioFileWriter,
  subscribeStudioConnections,
} from "./studioConnections";
import { startStudioTab, useStudioKeepAliveStore } from "./studioKeepAliveState";
import {
  studioTabScope,
  studioTabScopeForKey,
  studioTabSurfaceId,
  useStudioStore,
} from "./studioStore";
import { chooseStudioTabIn, studioSurfaceScope } from "./studioTabs";
import { useStudioEnabledEnvironmentIds } from "./useStudioEnabled";

const studioAutomation = createStudioAutomationAtoms(connectionAtomRuntime);

const REPORT_THROTTLE_MS = 150;
/** Request ids this window already answered, so a resubscribe's replayed event is not run twice. */
const ANSWERED_LIMIT = 64;

const pageClientId = randomUUID();

/**
 * One id per page. Not sessionStorage: a `window.open` child or a duplicated tab copies it, and two
 * windows sharing an id connect as one host, so the broker evicts one.
 */
function studioAutomationClientId(): string {
  return pageClientId;
}

function readWorkspaceRoot(ref: ScopedThreadRef): string | null {
  const thread = readThreadShell(ref);
  if (thread === null) return null;
  return (
    thread.worktreePath ??
    readProject(scopeProjectRef(ref.environmentId, thread.projectId))?.workspaceRoot ??
    null
  );
}

const windowFocused = () => document.hasFocus() && document.visibilityState === "visible";

/** The window's running Studio tabs: started here, and still held by their owner's panel. */
function readStudioTabs(): ReadonlyArray<StudioWindowTab> {
  const { byThreadKey } = useRightPanelStore.getState();
  const { started } = useStudioKeepAliveStore.getState();
  return Object.entries(byThreadKey).flatMap(([threadKey, panel]) => {
    const owner = parseScopedThreadKey(threadKey);
    if (!owner) return [];
    return panel.surfaces.flatMap((surface) => {
      if (surface.kind !== "studio" || surface.owner) return [];
      const scope = studioTabScopeForKey(threadKey, surface.id);
      if (!started[scope]) return [];
      const sharedWith = studioTabSharedWith(byThreadKey, threadKey, surface.id).flatMap(
        (key) => parseScopedThreadKey(key)?.threadId ?? [],
      );
      return [{ scope, tabId: surface.id, owner, sharedWith }];
    });
  });
}

/** Re-reports when tabs start, close, or are shared or unshared. */
function subscribeStudioTabs(listener: () => void): () => void {
  const stopConnections = subscribeStudioConnections(listener);
  const stopPanels = useRightPanelStore.subscribe((state, previous) => {
    if (state.byThreadKey !== previous.byThreadKey) listener();
  });
  const stopStarted = useStudioKeepAliveStore.subscribe(listener);
  return () => {
    stopConnections();
    stopPanels();
    stopStarted();
  };
}

function createStudioAutomationWindow(environmentId: EnvironmentId): StudioAutomationWindow {
  return {
    environmentId,
    entries: studioConnections,
    subscribe: subscribeStudioConnections,
    focused: windowFocused,
    tabs: readStudioTabs,
    workspaceRoot: readWorkspaceRoot,
    selectApp: (scope, appId) => useStudioStore.getState().selectApp(scope, appId),
    openDocument: (scope, appId, document) =>
      useStudioStore.getState().openDocument(scope, appId, document),
    // An agent's own thread, not the panel that hosts it while it shows as a side chat.
    studioTabScope: (thread, appId, owned) => {
      const surface = chooseStudioTabIn(thread, appId, owned);
      return surface === null ? null : studioSurfaceScope(thread, surface);
    },
    newStudioTabScope: (thread) => studioTabScope(thread, `studio:${randomUUID()}`),
    showStudio: (thread, scope) => {
      const surfaceId = studioTabSurfaceId(scope);
      if (surfaceId === null) return;
      useRightPanelStore.getState().openStudio(thread, surfaceId, true);
      startStudioTab(scope);
    },
    agentCursor: (scope, connection) => studioAgentCursorCaptures.request(scope, connection),
    saveFile: async (scope, file) => {
      const write = studioFileWriter(scope);
      if (write === undefined) return { status: "failed", reason: "That Studio has closed." };
      return write(
        { cwd: file.cwd, relativePath: file.relativePath, becomesDocument: false },
        file.bytes,
        file.signal,
      );
    },
    readFile: async (scope, file) => {
      const read = studioFileReader(scope);
      if (read === undefined) throw new Error("That Studio has closed.");
      return read(file, file.signal);
    },
  };
}

/** Connects this window to every Studio-enabled environment's broker as an agent-control host. */
export function StudioAutomationHosts() {
  const environmentIds = useStudioEnabledEnvironmentIds();
  return environmentIds.map((environmentId) => (
    <StudioAutomationHost key={environmentId} environmentId={environmentId} />
  ));
}

function StudioAutomationHost(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const registry = useContext(RegistryContext);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const answered = useRef<string[]>([]);
  // The host is keyed by environment, so these keep one identity, and one stream, for its life.
  const [win] = useState(() => createStudioAutomationWindow(environmentId));
  const [requestsAtom] = useState(() =>
    studioAutomation.requests({
      environmentId,
      input: { clientId: studioAutomationClientId() },
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds the broker's request stream open and answers every request it delivers.
  useEffect(() => {
    const clientId = studioAutomationClientId();
    const run = (eventConnectionId: string, request: StudioAutomationRequest) => {
      const key = `${eventConnectionId}:${request.requestId}`;
      if (answered.current.includes(key)) return;
      answered.current.push(key);
      if (answered.current.length > ANSWERED_LIMIT) answered.current.shift();
      void dispatchStudioAutomationRequest(win, request).then((response) =>
        runAtomCommand(
          registry,
          studioAutomation.respond,
          {
            environmentId,
            input: {
              clientId,
              connectionId: eventConnectionId,
              requestId: request.requestId,
              ...response,
            },
          },
          { reportFailure: false },
        ),
      );
    };
    const consume = (result: AsyncResult.AsyncResult<StudioAutomationStreamEvent, unknown>) => {
      if (!AsyncResult.isSuccess(result)) return;
      const event = result.value;
      setConnectionId(event.connectionId);
      if (event.type === "request") run(event.connectionId, event.request);
    };
    return registry.subscribe(requestsAtom, consume, { immediate: true });
  }, [environmentId, registry, requestsAtom, win]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tells the broker which Studio tabs this window runs whenever they or its focus change.
  useEffect(() => {
    if (connectionId === null) return;
    const clientId = studioAutomationClientId();
    let lastKey: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const status = windowStudioStatus(win);
      const key = JSON.stringify(status);
      if (key === lastKey) return;
      lastKey = key;
      void runAtomCommand(
        registry,
        studioAutomation.report,
        { environmentId, input: { clientId, connectionId, status } },
        { reportFailure: false },
      ).then((result) => {
        if (result._tag === "Failure" && lastKey === key) lastKey = null;
      });
    };
    const schedule = () => {
      if (timer === null) timer = setTimeout(flush, REPORT_THROTTLE_MS);
    };
    flush();
    const stopTabs = subscribeStudioTabs(schedule);
    window.addEventListener("focus", schedule);
    window.addEventListener("blur", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (timer !== null) clearTimeout(timer);
      stopTabs();
      window.removeEventListener("focus", schedule);
      window.removeEventListener("blur", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [connectionId, environmentId, registry, win]);

  return null;
}
