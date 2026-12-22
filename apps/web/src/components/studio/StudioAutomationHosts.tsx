import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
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

import { useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { connectionAtomRuntime } from "~/connection/runtime";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import type { AppRouter } from "~/router";
import { readProject, readThreadShell } from "~/state/entities";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "~/threadRoutes";

import {
  dispatchStudioAutomationRequest,
  windowStudioStatus,
  type StudioAutomationWindow,
} from "./studioAutomationDispatch";
import { studioAgentCursorCaptures } from "./studioAgentCursorCapture";
import {
  studioConnections,
  studioFileWriter,
  subscribeStudioConnections,
} from "./studioConnections";
import {
  isStudioWindowScope,
  studioSession,
  studioWindowScope,
  studioTabScope,
  studioTabSurfaceId,
  useStudioStore,
} from "./studioStore";
import { chooseStudioTab } from "./studioTabs";
import { parseStudioWindowSearch } from "./studioWindow";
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

function readShownThread(router: AppRouter): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  return resolveActiveThreadRouteRef(target, draft);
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

function createStudioAutomationWindow(
  environmentId: EnvironmentId,
  router: AppRouter,
): StudioAutomationWindow {
  const shownThread = () => readShownThread(router);
  return {
    environmentId,
    entries: studioConnections,
    subscribe: subscribeStudioConnections,
    focused: windowFocused,
    shownThread,
    isStudioWindow: () =>
      router.state.location.pathname.startsWith("/studio") ||
      (shownThread() === null && [...studioConnections().keys()].some(isStudioWindowScope)),
    studioWindowEnvironmentId: () => {
      const location = router.state.location;
      if (location.pathname.startsWith("/studio")) {
        return parseStudioWindowSearch(location.search)?.environmentId ?? null;
      }
      const sessions = useStudioStore.getState().sessions;
      const scope = [...studioConnections().keys()].find(isStudioWindowScope);
      return scope === undefined
        ? null
        : (studioSession(sessions, scope).document?.environmentId ?? null);
    },
    studioWindowScope: () => {
      const location = router.state.location;
      if (location.pathname.startsWith("/studio")) {
        const search = parseStudioWindowSearch(location.search);
        return search === null ? null : studioWindowScope(search.windowId);
      }
      return [...studioConnections().keys()].find(isStudioWindowScope) ?? null;
    },
    workspaceRoot: readWorkspaceRoot,
    selectApp: (scope, appId) => useStudioStore.getState().selectApp(scope, appId),
    openDocument: (scope, appId, document) =>
      useStudioStore.getState().openDocument(scope, appId, document),
    studioTabScope: (thread, appId) => {
      const host = rightPanelHostRef(thread);
      const surfaceId = chooseStudioTab(host, appId);
      return surfaceId === null ? null : studioTabScope(host, surfaceId);
    },
    newStudioTabScope: (thread) =>
      studioTabScope(rightPanelHostRef(thread), `studio:${randomUUID()}`),
    showStudio: (thread, scope) => {
      const surfaceId = studioTabSurfaceId(scope);
      if (thread && surfaceId) useRightPanelStore.getState().openStudio(thread, surfaceId);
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
  };
}

/** Connects this window to every Studio-enabled environment's broker as an agent-control host. */
export function StudioAutomationHosts(props: { readonly router: AppRouter }) {
  const environmentIds = useStudioEnabledEnvironmentIds();
  return environmentIds.map((environmentId) => (
    <StudioAutomationHost key={environmentId} environmentId={environmentId} router={props.router} />
  ));
}

function StudioAutomationHost(props: {
  readonly environmentId: EnvironmentId;
  readonly router: AppRouter;
}) {
  const { environmentId, router } = props;
  const registry = useContext(RegistryContext);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const answered = useRef<string[]>([]);
  // The host is keyed by environment, so these keep one identity, and one stream, for its life.
  const [win] = useState(() => createStudioAutomationWindow(environmentId, router));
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tells the broker what this window shows whenever its Studio panels or focus change.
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
    const stopConnections = subscribeStudioConnections(schedule);
    const stopRouter = router.subscribe("onResolved", schedule);
    window.addEventListener("focus", schedule);
    window.addEventListener("blur", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (timer !== null) clearTimeout(timer);
      stopConnections();
      stopRouter();
      window.removeEventListener("focus", schedule);
      window.removeEventListener("blur", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [connectionId, environmentId, registry, router, win]);

  return null;
}
