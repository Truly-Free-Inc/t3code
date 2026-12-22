import type { EnvironmentId } from "@t3tools/contracts";

/** The Studio surface: one app switcher over every Craft app. Built out in StudioPanel's own PR work. */
export function StudioPanel(props: {
  readonly environmentId: EnvironmentId;
  /** `scopedThreadKey` of the panel's thread, or STUDIO_WINDOW_SCOPE in the dedicated window. */
  readonly scope: string;
  /** The thread's workspace root, when it has one; workspace files open and save against it. */
  readonly workspaceRoot: string | null;
  readonly threadId: string | null;
  /** False while another tab is selected: the app stays mounted but hidden. */
  readonly shown: boolean;
}) {
  return <div data-studio-panel={props.scope} className="flex min-h-0 flex-1 flex-col" />;
}
