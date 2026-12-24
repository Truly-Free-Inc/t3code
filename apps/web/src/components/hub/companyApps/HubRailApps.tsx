import type { CompanyApp } from "@t3tools/client-runtime/company-apps";
import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { MouseEvent } from "react";

import { isElectron } from "../../../env";
import { readLocalApi } from "../../../localApi";
import { shownCompanyAppId, useNavigateToMainApp } from "../../sidebar/mainAppLocation";
import { HubRailButton } from "../HubRailButton";
import { CompanyAppIcon } from "./CompanyAppIcon";
import {
  closeCompanyApp,
  companyAppUrl,
  openInDefaultBrowser,
  reloadCompanyApp,
  useCompanyApps,
  useOpenCompanyApps,
  useShowCompanyApp,
} from "./companyAppStore";

/** The company's apps, below The Hub's own sections. */
export function HubRailApps() {
  const gt = useGT();
  const show = useShowCompanyApp();
  const navigateToMainApp = useNavigateToMainApp();
  const apps = useCompanyApps();
  const openApps = useOpenCompanyApps();
  const shownId = useLocation({ select: ({ pathname }) => shownCompanyAppId(pathname) });
  if (apps.length === 0) return null;

  const showMenu = async (event: MouseEvent, app: CompanyApp) => {
    // In a browser this is a plain link's button, so the browser's own menu is enough.
    if (!isElectron) return;
    event.preventDefault();
    const running = openApps[app.id] !== undefined;
    const chosen = await readLocalApi()?.contextMenu.show(
      [
        ...(running ? [{ id: "reload" as const, label: gt`Reload` }] : []),
        { id: "browser" as const, label: gt`Open in browser` },
        ...(running
          ? [{ id: "close" as const, label: gt`Close ${{ app: app.name }}`, separatorBefore: true }]
          : []),
      ],
      { x: event.clientX, y: event.clientY },
    );
    if (chosen === "reload") reloadCompanyApp(app);
    if (chosen === "browser") openInDefaultBrowser(companyAppUrl(app));
    if (chosen === "close") {
      if (shownId === app.id) await navigateToMainApp();
      closeCompanyApp(app.id);
    }
  };

  return (
    <div
      role="group"
      aria-label={gt`Company apps`}
      className="mt-1 flex flex-col gap-1 border-t border-sidebar-border pt-2"
    >
      {apps.map((app) => (
        <HubRailButton
          key={app.id}
          active={shownId === app.id}
          open={shownId !== app.id && openApps[app.id] !== undefined}
          icon={<CompanyAppIcon app={app} />}
          label={app.name}
          onClick={() => void show(app)}
          onContextMenu={(event) => void showMenu(event, app)}
        />
      ))}
    </div>
  );
}
