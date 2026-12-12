import {
  teamRelayConversationKey,
  type EnvironmentId,
  type TeamRelayConversation,
} from "@t3tools/contracts";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { BuildingIcon, ShieldIcon, UsersIcon, type LucideIcon } from "lucide-react";

import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { COMMS_TAB_PATHS } from "../comms/comms.logic";
import { useCommsTabs } from "../comms/useCommsTabs";
import { openMessagingDialog, type MessagingDialog } from "../teamRelay/messagingDialog";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { parseConversationKey } from "../teamRelay/teamRelayChat.logic";
import { TeamRelayConversationList } from "../teamRelay/TeamRelayConversationList";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const MANAGE = {
  people: { label: msg({ context: "Messaging sidebar entry" })`People`, icon: UsersIcon },
  org: { label: msg({ context: "Messaging sidebar entry" })`Org & migration`, icon: BuildingIcon },
  compliance: {
    label: msg({ context: "Messaging sidebar entry" })`Compliance`,
    icon: ShieldIcon,
  },
} as const satisfies Record<string, { label: unknown; icon: LucideIcon }>;
const MANAGE_TABS = ["people", "org", "compliance"] as const;
const CHAT_PATH = COMMS_TAB_PATHS.chat;

/**
 * The main sidebar in Messaging mode, and Messaging's only rail: search, channels, DMs and
 * shared threads, then the Manage pages the relay allows. Until signed in, the Messaging page
 * carries the sign-in prompt, so this stays empty rather than repeating it.
 */
export function SidebarMessagingNav({ onNavigate }: { readonly onNavigate: () => void }) {
  const environmentId = useTeamRelayChatEnvironmentId();
  const { status, tabs } = useCommsTabs(environmentId);
  const pathname = useLocation({ select: (location) => location.pathname });
  const messages = useMessages();
  const gt = useGT();
  const manage = MANAGE_TABS.filter((tab) => tabs.includes(tab));

  return (
    <div className="flex flex-col gap-4">
      {status?.state === "unreachable" ? (
        <p className="mx-2 rounded-md border border-sidebar-border/60 p-3 text-sidebar-muted-foreground text-xs">
          {gt`Couldn't reach your org's Messaging server.`}
        </p>
      ) : null}
      {environmentId !== null && status?.state === "connected" ? (
        <SidebarConversations
          environmentId={environmentId}
          onChat={pathname === CHAT_PATH}
          onNavigate={onNavigate}
        />
      ) : null}
      {manage.length > 0 ? (
        <div>
          <p className="px-4 pb-1 font-medium text-muted-foreground text-xs">{gt`Manage`}</p>
          <SidebarMenu aria-label={gt`Manage Messaging`}>
            {manage.map((tab) => {
              const { label, icon: Icon } = MANAGE[tab];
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
      ) : null}
    </div>
  );
}

function SidebarConversations({
  environmentId,
  onChat,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly onChat: boolean;
  readonly onNavigate: () => void;
}) {
  const messages = useMessages();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { readonly c?: string };
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
    messages,
  );
  if (overview.data === null) return null;
  const selected = onChat ? parseConversationKey(search.c) : null;

  const open = (conversation: TeamRelayConversation) => {
    onNavigate();
    void navigate({ to: CHAT_PATH, search: { c: teamRelayConversationKey(conversation) } });
  };
  const openDialog = (dialog: Exclude<MessagingDialog, null>) => {
    // The dialogs live on the chat page; open it first when another Messaging page is showing.
    if (!onChat) void navigate({ to: CHAT_PATH });
    onNavigate();
    openMessagingDialog(dialog);
  };
  return (
    <TeamRelayConversationList
      environmentId={environmentId}
      overview={overview.data}
      selected={selected}
      onSelect={open}
      onDialog={openDialog}
    />
  );
}
