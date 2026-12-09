import type { EnvironmentId, TeamRelayStatus } from "@t3tools/contracts";
import { Link, Navigate, Outlet } from "@tanstack/react-router";
import { T, useGT, useMessages, msg } from "gt-react";
import { createContext, useContext, type ReactNode } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { COMMS_TAB_PATHS, type CommsTab } from "./comms.logic";
import { useCommsTabs } from "./useCommsTabs";

const TAB_LABELS = {
  chat: msg({ context: "Comms tab: Team Relay chat" })`Chat`,
  bots: msg({ context: "Comms tab" })`Bots`,
  people: msg({ context: "Comms tab" })`People`,
  org: msg({ context: "Comms tab" })`Org admin`,
  compliance: msg({ context: "Comms tab" })`Compliance`,
} as const satisfies Record<CommsTab, unknown>;

interface CommsContextValue {
  readonly environmentId: EnvironmentId;
  /** Null until the relay answered. */
  readonly status: TeamRelayStatus | null;
  readonly statusSettled: boolean;
  readonly tabs: ReadonlyArray<CommsTab>;
}

const CommsContext = createContext<CommsContextValue | null>(null);

export function useComms(): CommsContextValue {
  const value = useContext(CommsContext);
  if (value === null) throw new Error("Comms tabs render inside CommsLayout.");
  return value;
}

/**
 * Comms: Team Relay chat, bots, people, org admin and compliance, through the server whose key
 * talks to the relay. Tabs follow the role the relay reports; the relay still decides each call.
 */
export function CommsLayout() {
  const gt = useGT();
  const environmentId = useTeamRelayChatEnvironmentId();
  return (
    <SidebarInset
      {...workspaceAreaProps("team-relay", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {environmentId === null ? (
          <>
            <CommsHeader tabs={[]} />
            <p className="p-6 text-muted-foreground text-sm">
              {gt`Team Relay is off. Turn it on in Settings → Labs, then set the relay URL in Settings → Team Relay.`}
            </p>
          </>
        ) : (
          <CommsBody key={environmentId} environmentId={environmentId} />
        )}
      </div>
    </SidebarInset>
  );
}

function CommsBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { status, statusSettled, tabs } = useCommsTabs(environmentId);
  return (
    <CommsContext value={{ environmentId, status, statusSettled, tabs }}>
      <CommsHeader tabs={tabs} />
      {/* Bots and People reuse Settings rows, which read the scope; pin it to this server. */}
      <SettingsScopeProvider search={{ machine: environmentId }} singleEnvironment onChange={noop}>
        <Outlet />
      </SettingsScopeProvider>
    </CommsContext>
  );
}

const noop = () => {};

function CommsHeader({ tabs }: { readonly tabs: ReadonlyArray<CommsTab> }) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <WorkspacePageHeader electron={isElectron} className="relative bg-background">
      <WorkspaceBreadcrumb ariaLabel={gt`Comms breadcrumb`}>
        <WorkspaceBreadcrumbItem current>
          <h1 className="truncate">
            <T>Comms</T>
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {tabs.length > 0 ? (
        <nav aria-label={gt`Comms sections`} className="flex min-w-0 items-center gap-1">
          {tabs.map((tab) => (
            <Link
              key={tab}
              to={COMMS_TAB_PATHS[tab]}
              className={cn(
                "rounded-md px-2 py-1 text-muted-foreground text-sm hover:bg-accent hover:text-foreground",
                "aria-[current=page]:bg-accent aria-[current=page]:text-foreground",
              )}
            >
              {messages(TAB_LABELS[tab])}
            </Link>
          ))}
        </nav>
      ) : null}
    </WorkspacePageHeader>
  );
}

/**
 * A tab's page once the relay says who this is; a hidden tab sends its deep link back to Chat.
 * Chat and Bots don't wait on the role.
 */
export function CommsTabPage({
  tab,
  children,
}: {
  readonly tab: CommsTab;
  readonly children: (context: CommsContextValue) => ReactNode;
}) {
  const context = useComms();
  if (!context.tabs.includes(tab)) {
    if (!context.statusSettled && tab !== "bots") return <CommsTabSkeleton />;
    return <Navigate to="/comms/chat" replace />;
  }
  return (
    <div className="topbar-scroll-fade flex-1 overflow-y-auto">
      <WorkspacePageContainer width="wide" className="gap-8">
        {children(context)}
      </WorkspacePageContainer>
    </div>
  );
}

function CommsTabSkeleton() {
  return (
    <WorkspacePageContainer width="wide">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-8 w-full" />
    </WorkspacePageContainer>
  );
}
