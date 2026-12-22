import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { APP_DISPLAY_NAME } from "../branding";
import { StudioPanel } from "../components/studio/StudioPanel";
import { STUDIO_WINDOW_SCOPE, useStudioStore } from "../components/studio/studioStore";
import {
  listenForStudioWindowAppSelection,
  parseStudioWindowSearch,
  type StudioWindowSearch,
} from "../components/studio/studioWindow";
import { useStudioEnabled } from "../components/studio/useStudioEnabled";
import { useEnvironmentConnectedWithConfig } from "../state/environments";

// The dedicated Studio window: shell-less, but behind the same auth as the app.
export const Route = createFileRoute("/studio")({
  validateSearch: (search: Record<string, unknown>): Partial<StudioWindowSearch> =>
    parseStudioWindowSearch(search) ?? {},
  beforeLoad: ({ context, search }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    if (search.environmentId === undefined) throw notFound();
    return { studioEnvironmentId: search.environmentId };
  },
  // Once, not in beforeLoad: that runs again on invalidate and would undo a later app choice.
  onEnter: ({ search }) => {
    if (search.app !== undefined) {
      useStudioStore.getState().selectApp(STUDIO_WINDOW_SCOPE, search.app);
    }
  },
  component: StudioWindowRoute,
});

function StudioWindowRoute() {
  const { studioEnvironmentId: environmentId } = Route.useRouteContext();
  const gt = useGT();
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const studioEnabled = useStudioEnabled(environmentId);
  const title = gt`Studio`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the browser window; the app's title writer skips this route
  useEffect(() => {
    document.title = `${title} - ${APP_DISPLAY_NAME}`;
  }, [title]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows app choices the main window posts to this one
  useEffect(() => listenForStudioWindowAppSelection(), []);

  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-10 shrink-0 items-center border-b px-4 text-sm font-medium">
        {title}
      </header>
      {!connected ? (
        <p className="m-auto text-sm text-muted-foreground">
          {gt`Waiting for this environment to connect.`}
        </p>
      ) : !studioEnabled ? (
        <p className="m-auto text-sm text-muted-foreground">
          {gt`Studio is off for this environment. Turn it on in Settings, under Labs.`}
        </p>
      ) : (
        <StudioPanel
          environmentId={environmentId}
          scope={STUDIO_WINDOW_SCOPE}
          workspaceRoot={null}
          threadId={null}
          shown
        />
      )}
    </div>
  );
}
