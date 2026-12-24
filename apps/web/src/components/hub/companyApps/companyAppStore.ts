import { COMPANY_APPS, type CompanyApp } from "@t3tools/client-runtime/company-apps";
import type { DesktopPreviewTabState } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";

import { isElectron } from "../../../env";
import { useClientSettings } from "../../../hooks/useSettings";
import { readLocalApi } from "../../../localApi";
import { previewBridge } from "../../preview/previewBridge";

/** A company app that is open in the desktop app, on screen or behind another page. */
export interface OpenCompanyApp {
  /** What its page loads when it starts: the app's home, or the address a crash interrupted. */
  readonly startUrl: string;
  /** Every start gets a webview of its own, because Electron can't revive one that crashed. */
  readonly starts: number;
  /** Its page has drawn since it last started or failed to load. */
  readonly ready: boolean;
  /**
   * Chromium's name for why the last load failed, such as ERR_NAME_NOT_RESOLVED. Kept here because
   * `tab.navStatus` reads as a success again once the blank error page has a title.
   */
  readonly failure: string | null;
  /** It crashed again and again, so it waits for someone to try again. */
  readonly stopped: boolean;
  readonly tab: DesktopPreviewTabState | null;
}

/** The open apps by id. */
export const useOpenCompanyApps = create<Readonly<Record<string, OpenCompanyApp>>>()(() => ({}));

const NO_APPS: ReadonlyArray<CompanyApp> = [];

/** The company's apps, once this device turned them on in Labs. */
export function useCompanyApps(): ReadonlyArray<CompanyApp> {
  return useClientSettings((settings) => settings.companyAppsEnabled) ? COMPANY_APPS : NO_APPS;
}

/** The app's tab in the desktop browser, which draws its page. */
export const companyAppTabId = (id: string) => `company-app:${id}`;

export function updateCompanyApp(id: string, change: Partial<OpenCompanyApp>): void {
  const open = useOpenCompanyApps.getState()[id];
  if (open) useOpenCompanyApps.setState({ [id]: { ...open, ...change } });
}

export function openCompanyApp(app: CompanyApp): void {
  if (useOpenCompanyApps.getState()[app.id]) return;
  useOpenCompanyApps.setState({
    [app.id]: {
      startUrl: app.url,
      starts: 1,
      ready: false,
      failure: null,
      stopped: false,
      tab: null,
    },
  });
}

/** Ends the app's page. What it had not saved is gone; its sign-in stays. */
export function closeCompanyApp(id: string): void {
  const { [id]: _closed, ...open } = useOpenCompanyApps.getState();
  useOpenCompanyApps.setState(open, true);
}

/** Where the app is now, or its home while nothing has loaded. */
export function companyAppUrl(app: CompanyApp): string {
  const status = useOpenCompanyApps.getState()[app.id]?.tab?.navStatus;
  return status === undefined || status.kind === "Idle" ? app.url : status.url;
}

/** Replaces the app's page with a fresh one. */
export function restartCompanyApp(id: string, startUrl: string): void {
  const open = useOpenCompanyApps.getState()[id];
  if (open) updateCompanyApp(id, { startUrl, starts: open.starts + 1, stopped: false });
}

export function reloadCompanyApp(app: CompanyApp): void {
  const open = useOpenCompanyApps.getState()[app.id];
  if (!open) return;
  if (open.stopped) {
    // The page it was on may be what crashes it.
    restartCompanyApp(app.id, app.url);
    return;
  }
  void previewBridge?.refresh(companyAppTabId(app.id)).catch(() => undefined);
}

/** What the app's place shows: its own page, or The Hub's notice while there is none to show. */
export function companyAppView(
  open: OpenCompanyApp | undefined,
): "loading" | "page" | "unreachable" | "stopped" {
  if (open?.stopped) return "stopped";
  if (open && open.failure !== null) return "unreachable";
  return open?.ready ? "page" : "loading";
}

export function openInDefaultBrowser(url: string): void {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch(() => undefined);
}

/** Shows an app: inside The Hub in the desktop app, else in a browser tab of its own. */
export function useShowCompanyApp() {
  const navigate = useNavigate();
  return async (app: CompanyApp) => {
    if (isElectron) await navigate({ to: "/apps/$appId", params: { appId: app.id } });
    else openInDefaultBrowser(app.url);
  };
}
