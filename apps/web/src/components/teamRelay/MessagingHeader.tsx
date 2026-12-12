import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** Messaging's top bar. With a `title` it names an open conversation, at Slack's title size. */
export function MessagingHeader({
  title,
  icon,
  trailingEdge = true,
  hideTitle = false,
  children,
}: {
  readonly title?: string;
  readonly icon?: ReactNode;
  /** False when another pane's header sits to its right and reserves the window controls. */
  readonly trailingEdge?: boolean;
  /** Keeps "Messaging" for screen readers only, on pages whose own heading already says it. */
  readonly hideTitle?: boolean;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <WorkspacePageHeader
      data-chat-header
      electron={isElectron}
      reserveNativeControls={isElectron && trailingEdge}
      className="relative border-border border-b bg-background"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {icon}
        <WorkspaceBreadcrumb ariaLabel={gt`Messaging breadcrumb`} className="min-w-0 shrink">
          <WorkspaceBreadcrumbItem current>
            <h1
              className={cn(
                "truncate",
                title !== undefined && "font-bold text-lg",
                hideTitle && "sr-only",
              )}
            >
              {title ?? <T>Messaging</T>}
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {children}
      </div>
    </WorkspacePageHeader>
  );
}
