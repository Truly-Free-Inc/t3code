import { Link, useLocation } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  BuildingIcon,
  MessagesSquareIcon,
  ShieldIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

import { COMMS_TAB_PATHS, type CommsTab } from "../comms/comms.logic";
import { useCommsTabs } from "../comms/useCommsTabs";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { Button } from "../ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const ENTRIES = {
  chat: { label: msg({ context: "Messaging sidebar entry" })`Chat`, icon: MessagesSquareIcon },
  people: { label: msg({ context: "Messaging sidebar entry" })`People`, icon: UsersIcon },
  org: { label: msg({ context: "Messaging sidebar entry" })`Org admin`, icon: BuildingIcon },
  compliance: {
    label: msg({ context: "Messaging sidebar entry" })`Compliance`,
    icon: ShieldIcon,
  },
  bots: { label: msg({ context: "Messaging sidebar entry" })`Org team bots`, icon: BotIcon },
} as const satisfies Record<CommsTab, { label: unknown; icon: LucideIcon }>;

/**
 * The sidebar in Messaging mode. Messaging is always on, so with no relay or no sign-in it
 * still shows, pointing at the sign-in instead of disappearing.
 */
export function SidebarMessagingNav({ onNavigate }: { readonly onNavigate: () => void }) {
  const environmentId = useTeamRelayChatEnvironmentId();
  const { status, tabs } = useCommsTabs(environmentId);
  const pathname = useLocation({ select: (location) => location.pathname });
  const messages = useMessages();
  const gt = useGT();
  const connected = status?.state === "connected";

  return (
    <div className="flex flex-col gap-3">
      {connected ? null : (
        <div className="mx-2 flex flex-col gap-2 rounded-md border border-sidebar-border/60 p-3 text-sidebar-muted-foreground text-xs">
          <p>
            {environmentId === null
              ? gt`Sign in to your org to message teammates and team bots.`
              : status === null
                ? gt`Checking your org sign-in…`
                : status.state === "unreachable"
                  ? gt`Couldn't reach your org's Messaging server.`
                  : gt`Sign in to your org to message teammates and team bots.`}
          </p>
          <Button
            size="xs"
            variant="outline"
            render={<Link to="/settings/messaging" onClick={onNavigate} />}
          >
            <T>Sign in to your org</T>
          </Button>
        </div>
      )}
      <SidebarMenu aria-label={gt`Messaging`}>
        {tabs.map((tab) => {
          const { label, icon: Icon } = ENTRIES[tab];
          const to = COMMS_TAB_PATHS[tab];
          return (
            <SidebarMenuItem key={tab}>
              <SidebarMenuButton
                isActive={pathname === to}
                render={<Link to={to} onClick={onNavigate} />}
              >
                <Icon />
                <span>{messages(label)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </div>
  );
}
