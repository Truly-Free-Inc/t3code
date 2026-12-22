import { EnvironmentId, isStudioAppId, type StudioAppId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

import { isElectron } from "../../env";
import { toastManager } from "../ui/toast";
import { STUDIO_WINDOW_SCOPE, studioSession, useStudioStore } from "./studioStore";
import { confirmDiscardStudioChanges } from "./studioTabs";

export const STUDIO_WINDOW_PATH = "/studio";
const STUDIO_WINDOW_NAME = "thehub-studio";
const STUDIO_WINDOW_FEATURES = "popup,width=1400,height=900";
const SELECT_APP_MESSAGE = "thehub:studio-window:select-app";

export interface StudioWindowSearch {
  readonly environmentId: EnvironmentId;
  readonly app?: StudioAppId;
}

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

export function studioWindowHref(input: {
  readonly environmentId: EnvironmentId;
  readonly appId?: StudioAppId;
}): string {
  const params = new URLSearchParams({ environmentId: input.environmentId });
  if (input.appId !== undefined) params.set("app", input.appId);
  return `${STUDIO_WINDOW_PATH}?${params.toString()}`;
}

/** `null` when the window's URL names no environment, which the route treats as not found. */
export function parseStudioWindowSearch(
  search: Record<string, unknown>,
): StudioWindowSearch | null {
  const environmentId = Option.getOrNull(decodeEnvironmentId(search.environmentId));
  if (environmentId === null) return null;
  return isStudioAppId(search.app) ? { environmentId, app: search.app } : { environmentId };
}

// The `allowStudioWindow` IPC lands in the desktop shell separately; older shells lack it.
interface StudioWindowBridge {
  readonly allowStudioWindow?: (name: string) => Promise<void>;
}

let studioWindow: Window | null = null;

export function openStudioWindow(input: {
  environmentId: EnvironmentId;
  appId?: StudioAppId;
}): void {
  if (input.appId !== undefined) {
    useStudioStore.getState().selectApp(STUDIO_WINDOW_SCOPE, input.appId);
  }
  // Opening the same name again would navigate the window and drop its open document.
  if (studioWindow !== null && !studioWindow.closed) {
    if (input.appId !== undefined) {
      studioWindow.postMessage({ type: SELECT_APP_MESSAGE, appId: input.appId }, "/");
    }
    studioWindow.focus();
    return;
  }
  // Desktop routes with hash history, so there the route goes after `#`.
  const path = studioWindowHref(input);
  const href = new URL(isElectron ? `#${path}` : path, window.location.href).href;
  if (!isElectron) {
    // Synchronous, so the browser still counts the click as the reason for the pop-up.
    showWindowOrBlockedToast(window.open(href, STUDIO_WINDOW_NAME, STUDIO_WINDOW_FEATURES));
    return;
  }
  const bridge = window.desktopBridge as StudioWindowBridge | undefined;
  void (async () => {
    await bridge?.allowStudioWindow?.(STUDIO_WINDOW_NAME);
    showWindowOrBlockedToast(window.open(href, STUDIO_WINDOW_NAME, STUDIO_WINDOW_FEATURES));
  })();
}

function showWindowOrBlockedToast(opened: Window | null) {
  studioWindow = opened;
  if (opened !== null) return;
  void getMessages().then((m) => {
    toastManager.add({
      type: "error",
      title: m(msg("Allow pop-ups to open Studio in its own window.")),
    });
  });
}

/** In the Studio window: follows app choices sent by `openStudioWindow` while it is open. */
export function listenForStudioWindowAppSelection(): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { readonly type?: unknown; readonly appId?: unknown } | null;
    if (data?.type !== SELECT_APP_MESSAGE || !isStudioAppId(data.appId)) return;
    const appId = data.appId;
    const store = useStudioStore.getState();
    if (studioSession(store.sessions, STUDIO_WINDOW_SCOPE).appId === appId) return;
    void confirmDiscardStudioChanges(STUDIO_WINDOW_SCOPE).then((confirmed) => {
      if (confirmed) useStudioStore.getState().selectApp(STUDIO_WINDOW_SCOPE, appId);
    });
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
