import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { PlugZapIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { EmptyState } from "../ui/empty-state";
import { StudioAppView } from "./StudioAppView";
import { studioSession, useStudioStore } from "./studioStore";
import { markStudioTabUsed } from "./studioTabs";
import { useStudioEnabled } from "./useStudioEnabled";

/** One Studio tab: an app switcher over every Craft app. */
export function StudioPanel(props: {
  readonly environmentId: EnvironmentId;
  /** The tab's `studioTabScope`, or STUDIO_WINDOW_SCOPE in the dedicated window. */
  readonly scope: string;
  /** The thread's workspace root, when it has one; workspace files open and save against it. */
  readonly workspaceRoot: string | null;
  readonly threadId: string | null;
  /** False while another tab is selected: the app stays mounted but hidden. */
  readonly shown: boolean;
}) {
  const enabled = useStudioEnabled(props.environmentId);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const appId = useStudioStore((store) => studioSession(store.sessions, props.scope).appId);
  // Nothing installs or loads until the panel is first shown; after that the app stays mounted.
  const [activated, setActivated] = useState(props.shown);
  if (props.shown && !activated) setActivated(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Feeds the module-level recency that open requests use to pick a Studio tab.
  useEffect(() => {
    if (props.shown) markStudioTabUsed(props.scope);
  }, [props.shown, props.scope]);

  return (
    <div
      data-studio-panel={props.scope}
      className={cn("flex min-h-0 flex-1 flex-col", !props.shown && "hidden")}
    >
      {!enabled || !activated ? null : httpBaseUrl === null ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={<PlugZapIcon />}
            title={<T>Studio needs a direct connection to this environment</T>}
          />
        </div>
      ) : (
        <StudioAppView
          key={appId}
          environmentId={props.environmentId}
          scope={props.scope}
          threadId={props.threadId}
          workspaceRoot={props.workspaceRoot}
          appId={appId}
          httpBaseUrl={httpBaseUrl}
        />
      )}
    </div>
  );
}
