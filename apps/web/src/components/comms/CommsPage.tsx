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
import { MessagingSignInPrompt } from "../teamRelay/MessagingSignInPrompt";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { COMMS_TAB_PATHS, type CommsTab } from "./comms.logic";
import { useCommsTabs } from "./useCommsTabs";

const TAB_LABELS = {
  chat: msg({ context: "Messaging tab: Team Relay chat" })`Chat`,
  bots: msg({ context: "Messaging tab" })`Bots`,
  people: msg({ context: "Messaging tab" })`People`,
  org: msg({ context: "Messaging tab" })`Org admin`,
  compliance: msg({ context: "Messaging tab" })`Compliance`,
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
  if (value === null) throw new Error("Messaging tabs render inside CommsLayout or OrgBotsPage.");
  return value;
}

/**
 * Messaging: Team Relay chat, people, org admin and compliance, through the server whose key
 * talks to the relay. Tabs follow the role the relay reports; the relay still decides each call.
 */
export function CommsLayout() {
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
            <SignInEmptyState />
          </>
        ) : (
          <CommsBody key={environmentId} environmentId={environmentId}>
            <Outlet />
          </CommsBody>
        )}
      </div>
    </SidebarInset>
  );
}

function CommsBody({
  environmentId,
  header = "messaging",
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly header?: "messaging" | "org-bots";
  readonly children: ReactNode;
}) {
  const { status, statusSettled, tabs } = useCommsTabs(environmentId);
  const signedOut = status?.state === "unbound" || status?.state === "not-configured";
  return (
    <CommsContext value={{ environmentId, status, statusSettled, tabs }}>
      {header === "messaging" ? <CommsHeader tabs={tabs} /> : <OrgBotsHeader />}
      {signedOut ? (
        <SignInEmptyState />
      ) : (
        // Bots and People reuse Settings rows, which read the scope; pin it to this server.
        <SettingsScopeProvider
          search={{ machine: environmentId }}
          singleEnvironment
          onChange={noop}
        >
          {children}
        </SettingsScopeProvider>
      )}
    </CommsContext>
  );
}

/** `/bots/org`: the relay's team bots and approvals, inside the Bots workspace. */
export function OrgBotsPage({ children }: { readonly children: ReactNode }) {
  const environmentId = useTeamRelayChatEnvironmentId();
  if (environmentId === null) {
    return (
      <>
        <OrgBotsHeader />
        <SignInEmptyState />
      </>
    );
  }
  return (
    <CommsBody key={environmentId} environmentId={environmentId} header="org-bots">
      {children}
    </CommsBody>
  );
}

function OrgBotsHeader() {
  const gt = useGT();
  return (
    <WorkspacePageHeader electron={isElectron} className="relative bg-background">
      <WorkspaceBreadcrumb ariaLabel={gt`Bots breadcrumb`}>
        <WorkspaceBreadcrumbItem>
          <Link to="/bots" className="hover:text-foreground">
            <T>Bots</T>
          </Link>
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbItem current>
          <h1 className="truncate">
            <T>Org team bots</T>
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
    </WorkspacePageHeader>
  );
}

const noop = () => {};

function SignInEmptyState() {
  return (
    <div className="flex flex-1 items-start justify-center overflow-y-auto scrollbar-gutter-both p-6 pt-12">
      <MessagingSignInPrompt variant="panel" />
    </div>
  );
}

function CommsHeader({ tabs }: { readonly tabs: ReadonlyArray<CommsTab> }) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <WorkspacePageHeader electron={isElectron} className="relative bg-background">
      <WorkspaceBreadcrumb ariaLabel={gt`Messaging breadcrumb`}>
        <WorkspaceBreadcrumbItem current>
          <h1 className="truncate">
            <T>Messaging</T>
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {tabs.length > 0 ? (
        <nav aria-label={gt`Messaging sections`} className="flex min-w-0 items-center gap-1">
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
    return <Navigate to="/messaging/chat" replace />;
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
