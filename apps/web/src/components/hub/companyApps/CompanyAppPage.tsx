import type { CompanyApp } from "@t3tools/client-runtime/company-apps";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { BrowserSurfaceSlot } from "../../../browser/BrowserSurfaceSlot";
import { browserSurfaceElementId } from "../../../browser/browserSurfaceStore";
import { isElectron } from "../../../env";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { registerMenuAction } from "../../../shortcuts/dispatcher";
import { describePreviewError } from "../../preview/errorCodeMessages";
import { previewBridge } from "../../preview/previewBridge";
import { PreviewFindBar } from "../../preview/PreviewFindBar";
import { ZoomIndicator } from "../../preview/ZoomIndicator";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { RefreshIcon } from "../../ui/refresh-icon";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { SidebarInset } from "../../ui/sidebar";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { CompanyAppIcon } from "./CompanyAppIcon";
import {
  companyAppTabId,
  companyAppUrl,
  companyAppView,
  openCompanyApp,
  openInDefaultBrowser,
  reloadCompanyApp,
  useCompanyApps,
  useOpenCompanyApps,
} from "./companyAppStore";

export function CompanyAppPage({ appId }: { readonly appId: string }) {
  const app = useCompanyApps().find(({ id }) => id === appId);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {app === undefined ? (
        <CompanyAppsOff />
      ) : isElectron ? (
        <HostedCompanyApp key={app.id} app={app} />
      ) : (
        <CompanyAppInBrowser app={app} />
      )}
    </SidebarInset>
  );
}

function CompanyAppHeader({ app, children }: { app?: CompanyApp; children?: ReactNode }) {
  return (
    <WorkspacePageHeader electron={isElectron}>
      {children}
      {app ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <CompanyAppIcon app={app} className="size-4 shrink-0 text-muted-foreground" />
            <h1 className="truncate font-medium text-sm">{app.name}</h1>
          </div>
          {isElectron ? (
            <div className="ms-auto">
              <OpenInBrowser app={app} />
            </div>
          ) : null}
        </>
      ) : null}
    </WorkspacePageHeader>
  );
}

function OpenInBrowser({ app }: { readonly app: CompanyApp }) {
  return (
    <Button size="sm" variant="outline" onClick={() => openInDefaultBrowser(companyAppUrl(app))}>
      <ExternalLinkIcon />
      <T>Open in browser</T>
    </Button>
  );
}

function CompanyAppsOff() {
  const gt = useGT();
  return (
    <>
      <CompanyAppHeader />
      <EmptyState
        title={gt`This app isn't available`}
        description={gt`Company apps may be turned off on this device.`}
        primaryAction={
          <Button variant="outline" render={<Link to="/settings/labs" />}>
            <T>Open Labs settings</T>
          </Button>
        }
      />
    </>
  );
}

function CompanyAppInBrowser({ app }: { readonly app: CompanyApp }) {
  const gt = useGT();
  return (
    <>
      <CompanyAppHeader app={app} />
      <EmptyState
        icon={<CompanyAppIcon app={app} />}
        title={gt`${{ app: app.name }} opens in its own tab`}
        description={gt`The desktop app shows it here instead.`}
        primaryAction={<OpenInBrowser app={app} />}
      />
    </>
  );
}

function PageButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
      label={label}
      side="bottom"
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function HostedCompanyApp({ app }: { readonly app: CompanyApp }) {
  const gt = useGT();
  const m = useMessages();
  const tabId = companyAppTabId(app.id);
  const open = useOpenCompanyApps((apps) => apps[app.id]);
  const view = companyAppView(open);
  /** Counts the times Find was asked for since its bar opened; 0 while closed. */
  const [findRequest, setFindRequest] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the app in the layer outside the router, where it keeps running after this page closes
  useEffect(() => openCompanyApp(app), [app]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop hands these keys over from the app's page, which has the keyboard
  useEffect(() => {
    const stop = [
      registerMenuAction("preview.zoomIn", () => void previewBridge?.zoomIn(tabId)),
      registerMenuAction("preview.zoomOut", () => void previewBridge?.zoomOut(tabId)),
      registerMenuAction("preview.resetZoom", () => void previewBridge?.resetZoom(tabId)),
      registerMenuAction("preview.find", () => setFindRequest((request) => request + 1)),
    ];
    return () => {
      for (const unregister of stop) unregister();
    };
  }, [tabId]);

  const closeFind = () => {
    setFindRequest(0);
    document
      .getElementById(browserSurfaceElementId(tabId))
      ?.querySelector<HTMLElement>("webview")
      ?.focus();
  };
  const tryAgain = (
    <Button size="sm" onClick={() => reloadCompanyApp(app)}>
      <T>Try again</T>
    </Button>
  );

  return (
    <>
      <CompanyAppHeader app={app}>
        <div role="group" aria-label={gt`Navigation`} className="flex items-center gap-0.5">
          <PageButton
            label={gt({ context: "browser navigation" })`Back`}
            disabled={open?.tab?.canGoBack !== true}
            onClick={() => void previewBridge?.goBack(tabId)}
          >
            <ArrowLeftIcon />
          </PageButton>
          <PageButton
            label={gt({ context: "browser navigation" })`Forward`}
            disabled={open?.tab?.canGoForward !== true}
            onClick={() => void previewBridge?.goForward(tabId)}
          >
            <ArrowRightIcon />
          </PageButton>
          <PageButton label={gt`Reload`} onClick={() => reloadCompanyApp(app)}>
            <RefreshIcon />
          </PageButton>
        </div>
      </CompanyAppHeader>
      <div
        {...workspaceAreaProps("app", 1, app.name)}
        className="relative flex min-h-0 flex-1 border-t border-border outline-hidden"
      >
        <BrowserSurfaceSlot
          tabId={tabId}
          visible={view === "page"}
          className="absolute inset-0 size-full"
        >
          {findRequest > 0 && view === "page" ? (
            <PreviewFindBar tabId={tabId} focusRequestId={findRequest} onClose={closeFind} />
          ) : null}
        </BrowserSurfaceSlot>
        {view === "loading" ? (
          <EmptyState
            icon={<CompanyAppIcon app={app} />}
            title={gt`Loading ${{ app: app.name }}…`}
          />
        ) : null}
        {view === "unreachable" ? (
          <EmptyState
            icon={<CompanyAppIcon app={app} />}
            title={gt`${{ app: app.name }} can't be reached`}
            description={describePreviewError(open?.failure ?? "", m)}
            primaryAction={tryAgain}
            secondaryAction={<OpenInBrowser app={app} />}
          />
        ) : null}
        {view === "stopped" ? (
          <EmptyState
            icon={<CompanyAppIcon app={app} />}
            title={gt`${{ app: app.name }} stopped working`}
            description={gt`Its page crashed several times in a row.`}
            primaryAction={tryAgain}
            secondaryAction={<OpenInBrowser app={app} />}
          />
        ) : null}
        {open?.tab ? (
          // Above the page, which the browser layer draws at z-30.
          <div className="pointer-events-none absolute inset-0 z-40">
            <ZoomIndicator zoomFactor={open.tab.zoomFactor} />
          </div>
        ) : null}
      </div>
    </>
  );
}
