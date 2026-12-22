import { studioApp, type ScopedThreadRef, type StudioAppId } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";
import {
  isStudioSurfaceId,
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
  type StudioSurface,
} from "~/rightPanelStore";

import { studioConnection } from "./studioConnections";
import { studioSession, studioTabScope, useStudioStore, type StudioDocument } from "./studioStore";

const lastUsedByScope = new Map<string, number>();
let usageClock = 0;

/** Records that a Studio tab was shown, for picking the most recently used one. */
export function markStudioTabUsed(scope: string): void {
  lastUsedByScope.set(scope, ++usageClock);
}

/**
 * The Studio tab an open request reuses: the thread's selected Studio tab, else the most recently
 * used one showing `appId`, else the most recently used. Null when the thread has none.
 */
export function chooseStudioTab(
  threadRef: ScopedThreadRef,
  appId?: StudioAppId,
): StudioSurface["id"] | null {
  const host = rightPanelHostRef(threadRef);
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, host);
  const tabs = panel.surfaces.flatMap((surface) =>
    surface.kind === "studio" && isStudioSurfaceId(surface.id) ? [surface.id] : [],
  );
  if (tabs.length === 0) return null;
  const selected = tabs.find((id) => id === panel.activeSurfaceId);
  if (selected) return selected;
  // Never-shown tabs rank by tab order, after every shown one.
  const recency = (id: string, index: number) =>
    (lastUsedByScope.get(studioTabScope(host, id)) ?? 0) * tabs.length + index;
  const byRecency = tabs
    .map((id, index) => ({ id, rank: recency(id, index) }))
    .toSorted((left, right) => right.rank - left.rank)
    .map(({ id }) => id);
  const { sessions } = useStudioStore.getState();
  const showingApp =
    appId === undefined
      ? undefined
      : byRecency.find((id) => studioSession(sessions, studioTabScope(host, id)).appId === appId);
  return showingApp ?? byRecency[0] ?? null;
}

export interface StudioTabRequest {
  readonly appId?: StudioAppId;
  readonly document?: StudioDocument;
}

function applyStudioTab(
  host: ScopedThreadRef,
  surfaceId: StudioSurface["id"] | null,
  request: StudioTabRequest,
): string {
  const id = useRightPanelStore.getState().openStudio(host, surfaceId ?? undefined);
  const scope = studioTabScope(host, id);
  const studio = useStudioStore.getState();
  if (request.document !== undefined) {
    studio.openDocument(
      scope,
      request.appId ?? studioSession(studio.sessions, scope).appId,
      request.document,
    );
  } else if (request.appId !== undefined) {
    studio.selectApp(scope, request.appId);
  }
  markStudioTabUsed(scope);
  return scope;
}

/**
 * Shows the Studio tab `chooseStudioTab` picks, switched to the request's app and document, adding
 * one only when the thread has none. Asks first when that would discard unsaved work; false if
 * the person declined. Agent requests never ask; their dispatch checks `studioScopeIsDirty`.
 */
export async function openStudioTab(
  threadRef: ScopedThreadRef,
  request: StudioTabRequest = {},
): Promise<boolean> {
  const host = rightPanelHostRef(threadRef);
  const surfaceId = chooseStudioTab(host, request.appId);
  if (surfaceId !== null) {
    const scope = studioTabScope(host, surfaceId);
    const replaces =
      request.document !== undefined ||
      (request.appId !== undefined &&
        studioSession(useStudioStore.getState().sessions, scope).appId !== request.appId);
    if (replaces && !(await confirmDiscardStudioChanges(scope))) return false;
  }
  // The confirmed tab may have closed while the dialog was up.
  const stillOpen = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    host,
  ).surfaces.some((surface) => surface.id === surfaceId);
  applyStudioTab(host, stillOpen ? surfaceId : chooseStudioTab(host, request.appId), request);
  return true;
}

/** The mounted app in `scope` has changes it has not saved. */
export const studioScopeIsDirty = (scope: string): boolean =>
  studioConnection(scope)?.status.dirty === true;

/** True when none of `scopes` has unsaved changes, or the person agrees to discard them. */
export async function confirmDiscardStudioChanges(
  scopes: string | readonly string[],
  view?: Window,
): Promise<boolean> {
  const dirty = (typeof scopes === "string" ? [scopes] : scopes).filter(studioScopeIsDirty);
  const [first] = dirty;
  if (first === undefined) return true;
  const m = await getMessages();
  const message =
    dirty.length === 1
      ? m(
          msg`${{ app: studioApp(studioSession(useStudioStore.getState().sessions, first).appId).name }} has unsaved changes. Discard them?`,
        )
      : m(msg`${{ count: dirty.length }} Studio tabs have unsaved changes. Discard them?`);
  const owner = view ?? globalThis.window;
  return (
    (await requestConfirmDialog(message, { variant: "destructive" }, view)) ??
    owner.confirm(message)
  );
}
