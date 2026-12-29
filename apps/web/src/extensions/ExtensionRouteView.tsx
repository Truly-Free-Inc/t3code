import { useGT } from "gt-react";

import { EmptyState } from "../components/ui/empty-state";
import { ExtensionHostProvider, useExtensionAvailable } from "./ExtensionHostProvider";
import { extensionRouteForPath, useWebExtension } from "./webExtension";

/** One route of the extension, as a page or in a split pane. */
export function ExtensionRouteView({
  pathname,
  placement,
}: {
  readonly pathname: string;
  readonly placement: "page" | "pane";
}) {
  const gt = useGT();
  const available = useExtensionAvailable();
  const match = extensionRouteForPath(pathname, useWebExtension());
  if (!available || match === null) {
    return <EmptyState title={gt`This page isn't available here.`} />;
  }
  const RouteComponent = match.route.component;
  const route = <RouteComponent params={match.params} placement={placement} />;
  return (
    <ExtensionHostProvider>
      {placement === "page" ? (
        // A page reaches the window's top-right corner, where Windows and Linux draw the native
        // window controls over it. The extension draws its own headers, so keep their actions
        // clear of the controls here. `contents` leaves the extension's layout untouched; a pane
        // sits under the host's own bar, which already reserves the corner.
        <div
          data-slot="extension-page"
          className="contents wco:[&_header]:pr-(--workspace-native-controls-inset)"
        >
          {route}
        </div>
      ) : (
        route
      )}
    </ExtensionHostProvider>
  );
}
