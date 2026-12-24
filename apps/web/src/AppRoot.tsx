import { RouterProvider } from "@tanstack/react-router";
import { isElectron } from "./env";
import { startDesktopUpdateLaunchNotice } from "./components/sidebar/updateEverythingRun";
import { useMessages } from "gt-react";
import { useEffect } from "react";

import { startBackgroundThreadAnnouncements } from "./components/BackgroundThreadAnnouncer";
import { startHostFreezeToasts } from "./components/HostFreezeToastCoordinator";
import { startLegacyThreadMigrationToast } from "./components/LegacyThreadMigrationToast";
import { startPermissionUpdateNotices } from "./components/PermissionUpdateNotice";
import { startGuideRunNotifications } from "./components/pullRequest/guide/PullRequestGuideRunCoordinator";
import { installChatRouteCommands } from "./shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "./shortcuts/commandPaletteCommands";
import { useStableCallback } from "./hooks/useStableCallback";
import { appAtomRegistry } from "./rpc/atomRegistry";

import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { CompanyAppLayer } from "./components/hub/companyApps/CompanyAppLayer";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";
import { StudioAutomationHosts } from "./components/studio/StudioAutomationHosts";
import { StudioKeepAliveLayer } from "./components/studio/StudioKeepAlive";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

function AppNotifications({ router }: { readonly router: AppRouter }) {
  const m = useStableCallback(useMessages());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep notification history and shortcut registrations across language changes.
  useEffect(() => {
    const stop = [
      installChatRouteCommands(router, m),
      installCommandPaletteCommands(router, { messages: m }),
      startBackgroundThreadAnnouncements(appAtomRegistry, router, m),
      startHostFreezeToasts(m),
      startLegacyThreadMigrationToast(m),
      startPermissionUpdateNotices(router, m),
      startGuideRunNotifications(appAtomRegistry, router, m),
    ];
    if (isElectron) stop.push(startDesktopUpdateLaunchNotice(m));
    return () => {
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [router, m]);
  return null;
}

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({
  router,
  studioWindow = false,
}: {
  readonly router: AppRouter;
  /** The dedicated Studio window, whose main window already runs the app-wide hosts. */
  readonly studioWindow?: boolean;
}) {
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        {studioWindow ? null : <AppNotifications router={router} />}
        <RouterProvider router={router} />
        {studioWindow ? null : <ElectronBrowserHost />}
        {studioWindow ? null : <CompanyAppLayer router={router} />}
        {/* A Studio window runs its own host for its one tab, from its route. */}
        {studioWindow ? null : <StudioAutomationHosts />}
        {studioWindow ? null : <StudioKeepAliveLayer />}
        <QuitHoldOverlay />
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
