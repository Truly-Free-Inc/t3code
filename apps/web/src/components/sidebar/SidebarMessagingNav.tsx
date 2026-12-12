import { Link, useLocation } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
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
 * The sidebar in Messaging mode. Until signed in, the Messaging page itself carries the sign-in
 * prompt, so this list stays empty rather than repeating it.
 */
export function SidebarMessagingNav({ onNavigate }: { readonly onNavigate: () => void }) {
  const environmentId = useTeamRelayChatEnvironmentId();
  const { status, tabs } = useCommsTabs(environmentId);
  const pathname = useLocation({ select: (location) => location.pathname });
  const messages = useMessages();
  const gt = useGT();

  return (
    <div className="flex flex-col gap-3">
      {status?.state === "unreachable" ? (
        <p className="mx-2 rounded-md border border-sidebar-border/60 p-3 text-sidebar-muted-foreground text-xs">
          {gt`Couldn't reach your org's Messaging server.`}
        </p>
      ) : null}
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
