import type { CompanyApp } from "@t3tools/client-runtime/company-apps";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  browserSurfaceElementId,
  useBrowserSurfaceStore,
} from "../../../browser/browserSurfaceStore";
import { acquireDesktopTab } from "../../../browser/desktopTabLifetime";
import { BrowserSurfaceGuard } from "../../../browser/HostedBrowserWebview";
import { resolveHostedBrowserWebviewWrapperStyle } from "../../../browser/hostedBrowserWebviewStyle";
import { usePreviewWebviewConfig } from "../../../browser/previewWebviewConfigState";
import {
  INITIAL_WEBVIEW_CRASH_RECOVERY_STATE,
  planWebviewCrashRecovery,
} from "../../../browser/webviewCrashRecovery";
import { isElectron } from "../../../env";
import { useViewportSize } from "../../../hooks/useViewportSize";
import type { AppRouter } from "../../../router";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { previewBridge } from "../../preview/previewBridge";
import {
  companyAppTabId,
  companyAppUrl,
  openInDefaultBrowser,
  restartCompanyApp,
  updateCompanyApp,
  useCompanyApps,
  useOpenCompanyApps,
} from "./companyAppStore";

/** One sign-in for every company app, apart from the profiles people and agents browse with. */
const COMPANY_APPS_PROFILE_ID = "company-apps";

type Webview = HTMLElementTagNameMap["webview"];

interface WebviewLoadEvent extends Event {
  readonly isMainFrame: boolean;
  readonly isInPlace?: boolean;
  readonly errorCode?: number;
  readonly errorDescription?: string;
}

/** Chromium's code for a load that something else cut short, such as a newer one. */
const ERR_ABORTED = -3;

/**
 * Runs the open company apps. It sits outside the router, so an app keeps its page, its unsent work
 * and its connections while another page is on screen: Electron reloads a webview that moves.
 */
export function CompanyAppLayer({ router }: { readonly router: AppRouter }) {
  const environmentId = usePrimaryEnvironmentId();
  const apps = useCompanyApps();
  const openApps = useOpenCompanyApps();
  if (!isElectron || environmentId === null) return null;
  return (
    <div className="contents" data-electron-browser-host>
      {apps.map((app) => {
        const open = openApps[app.id];
        return open ? (
          <CompanyAppWebview
            key={app.id}
            app={app}
            environmentId={environmentId}
            starts={open.starts}
            startUrl={open.startUrl}
            router={router}
          />
        ) : null;
      })}
    </div>
  );
}

function CompanyAppWebview({
  app,
  environmentId,
  starts,
  startUrl,
  router,
}: {
  readonly app: CompanyApp;
  readonly environmentId: EnvironmentId;
  readonly starts: number;
  readonly startUrl: string;
  readonly router: AppRouter;
}) {
  const tabId = companyAppTabId(app.id);
  const config = usePreviewWebviewConfig(environmentId, COMPANY_APPS_PROFILE_ID);
  const partition = config?.partition;
  const viewport = useViewportSize();
  const surface = useBrowserSurfaceStore(
    useShallow((state) => ({
      rect: state.byTabId[tabId]?.rect ?? null,
      visible: state.byTabId[tabId]?.visible ?? false,
      zIndex: state.byTabId[tabId]?.zIndex ?? 30,
    })),
  );
  const active = surface.visible && surface.rect !== null;
  const reportShown = useEffectEvent(() => {
    void previewBridge?.setShown(tabId, active).catch(() => undefined);
  });
  const webviewRef = useRef<Webview | null>(null);
  const crashes = useRef(INITIAL_WEBVIEW_CRASH_RECOVERY_STATE);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this webview to the desktop browser and follows what its page does
  useEffect(() => {
    const webview = webviewRef.current;
    const bridge = previewBridge;
    if (!webview || !bridge || partition === undefined) return;
    let disposed = false;
    let restart: number | undefined;
    updateCompanyApp(app.id, { ready: false, failure: null, tab: null });
    const lease = acquireDesktopTab(tabId);
    const register = () => {
      void lease.ready
        .then(async () => {
          if (disposed) return;
          await bridge.registerWebview(tabId, webview.getWebContentsId());
          reportShown();
        })
        // Before the guest attaches there is no id to give; `did-attach` asks again.
        .catch(() => undefined);
    };
    const failed = () => useOpenCompanyApps.getState()[app.id]?.failure != null;
    const onLoadStarted = (event: Event) => {
      const { isMainFrame, isInPlace } = event as WebviewLoadEvent;
      if (isMainFrame && !isInPlace && failed()) {
        updateCompanyApp(app.id, { ready: false, failure: null });
      }
    };
    const onLoadFailed = (event: Event) => {
      const { isMainFrame, errorCode, errorDescription } = event as WebviewLoadEvent;
      if (!isMainFrame || errorCode === ERR_ABORTED) return;
      updateCompanyApp(app.id, { failure: errorDescription ?? "" });
    };
    const onDrawn = () => {
      register();
      // Chromium draws a blank page of its own after a failed load.
      if (!failed()) updateCompanyApp(app.id, { ready: true });
    };
    const onGone = () => {
      if (disposed || restart !== undefined) return;
      const recovery = planWebviewCrashRecovery(crashes.current, Date.now());
      if (recovery === null) {
        updateCompanyApp(app.id, { stopped: true });
        return;
      }
      crashes.current = recovery.state;
      const url = companyAppUrl(app);
      restart = window.setTimeout(() => restartCompanyApp(app.id, url), recovery.delayMs);
    };
    // A press inside the page never reaches this document, so open menus would stay open.
    const dismissMenus = () => {
      webview.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
      );
    };
    const onPageMessage = (event: Event) => {
      // Mirrors the host channels in apps/desktop/src/preview/GuestProtocol.ts.
      const { channel } = event as Event & { channel?: string };
      if (channel === "preview:pointer-down") dismissMenus();
      if (channel === "preview:page-focus") {
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        void router.navigate({ to: "/apps/$appId", params: { appId: app.id } });
      }
    };
    const listeners = [
      ["did-attach", register],
      ["did-start-navigation", onLoadStarted],
      ["did-fail-load", onLoadFailed],
      ["dom-ready", onDrawn],
      ["render-process-gone", onGone],
      ["destroyed", onGone],
      ["focus", dismissMenus],
      ["ipc-message", onPageMessage],
    ] as const;
    for (const [type, listener] of listeners) webview.addEventListener(type, listener);
    const stopState = bridge.onStateChange((changedTabId, tab) => {
      if (changedTabId === tabId) updateCompanyApp(app.id, { tab });
    });
    // Only one page of an app shows here, so a link that asks for a new tab gets a browser's.
    const stopLinks = bridge.onOpenLink((link) => {
      if (link.tabId === tabId) openInDefaultBrowser(link.url);
    });
    register();
    return () => {
      disposed = true;
      window.clearTimeout(restart);
      for (const [type, listener] of listeners) webview.removeEventListener(type, listener);
      stopState();
      stopLinks();
      lease.release();
    };
  }, [
    app,
    partition,
    router,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each start mounts a new webview under a new key, so this follows the new element.
    starts,
    tabId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the app's page know whether it is on screen, as a browser tab does
  useEffect(() => {
    void previewBridge?.setShown(tabId, active).catch(() => undefined);
  }, [active, tabId]);

  if (!config) return null;
  return (
    <div
      id={browserSurfaceElementId(tabId)}
      className="fixed overflow-hidden bg-background"
      style={resolveHostedBrowserWebviewWrapperStyle({
        active,
        renderingActive: active,
        zIndex: surface.zIndex,
        rect: surface.rect,
        hiddenSize: surface.rect ?? viewport,
      })}
      data-preview-viewport={tabId}
    >
      {active ? <BrowserSurfaceGuard tabId={tabId} edge={-1} /> : null}
      <webview
        key={`${partition}:${starts}`}
        ref={(node: HTMLElement | null) => {
          webviewRef.current = node as Webview | null;
        }}
        // Electron needs allowpopups at attachment. React drops boolean values for unknown attributes.
        {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
        src={startUrl}
        partition={config.partition}
        webpreferences={config.webPreferences}
        {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
        aria-hidden={active ? undefined : true}
        className="flex size-full bg-white"
      />
      {active ? <BrowserSurfaceGuard tabId={tabId} edge={1} /> : null}
    </div>
  );
}
