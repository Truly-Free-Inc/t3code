import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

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
    <WorkspacePageHeader data-chat-header electron={isElectron} className="relative bg-background">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {icon}
        <WorkspaceBreadcrumb ariaLabel={gt`Messaging breadcrumb`}>
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">{title ?? <T>Messaging</T>}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {children}
      </div>
    </WorkspacePageHeader>
  );
}
