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
  children,
}: {
  readonly title?: string;
  readonly icon?: ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <WorkspacePageHeader
      data-chat-header
      electron={isElectron}
      className="relative border-border/60 border-b bg-background"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {icon}
        <WorkspaceBreadcrumb ariaLabel={gt`Messaging breadcrumb`} className="min-w-0 shrink">
          <WorkspaceBreadcrumbItem current>
            <h1 className={cn("truncate", title !== undefined && "font-bold text-lg")}>
              {title ?? <T>Messaging</T>}
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {children}
      </div>
    </WorkspacePageHeader>
  );
}
