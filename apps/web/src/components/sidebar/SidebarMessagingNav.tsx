import type { EnvironmentId } from "@t3tools/contracts";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import {
  BuildingIcon,
  ShieldIcon,
  SquarePenIcon,
  TextSearchIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { COMMS_TAB_PATHS } from "../comms/comms.logic";
import { useCommsTabs } from "../comms/useCommsTabs";
import { openMessagingDialog, type MessagingDialog } from "../teamRelay/messagingDialog";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { parseConversationKey } from "../teamRelay/teamRelayChat.logic";
import { TeamRelayConversationList } from "../teamRelay/TeamRelayConversationList";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { SidebarListHeader } from "./SidebarListHeader";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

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

function useOpenMessagingDialog() {
  const navigate = useNavigate();
  const onChat = useLocation({ select: (location) => location.pathname === CHAT_PATH });
  return (dialog: Exclude<MessagingDialog, null>) => {
    // The chat page hosts the dialogs, even when opened from a Manage page.
    if (!onChat) void navigate({ to: CHAT_PATH });
    openMessagingDialog(dialog);
  };
}

export function SidebarMessagingHeader({
  searchQuery,
  onSearchQueryChange,
}: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
}) {
  const gt = useGT();
  const environmentId = useTeamRelayChatEnvironmentId();
  const { status } = useCommsTabs(environmentId);
  const openDialog = useOpenMessagingDialog();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const start = (dialog: "search" | "dm") => {
    onSearchQueryChange("");
    if (isMobile) setOpenMobile(false);
    openDialog(dialog);
  };
  const label = gt`Search conversations`;
  if (status?.state !== "connected") return <div className="h-8" />;
  return (
    <SidebarListHeader
      searchQuery={searchQuery}
      onSearchQueryChange={onSearchQueryChange}
      placeholder={label}
      searchLabel={label}
      clearLabel={gt`Clear search`}
    >
      <SidebarHeaderIconButton label={gt`Search messages`} onClick={() => start("search")}>
        <TextSearchIcon />
      </SidebarHeaderIconButton>
      <SidebarHeaderIconButton label={gt`New message`} onClick={() => start("dm")}>
        <SquarePenIcon />
      </SidebarHeaderIconButton>
    </SidebarListHeader>
  );
}

export function SidebarMessagingNav({
  searchQuery,
  onNavigate,
}: {
  readonly searchQuery: string;
  readonly onNavigate: () => void;
}) {
  const environmentId = useTeamRelayChatEnvironmentId();
  const { status, tabs } = useCommsTabs(environmentId);
  const pathname = useLocation({ select: (location) => location.pathname });
  const messages = useMessages();
  const gt = useGT();
  const manage = MANAGE_TABS.filter((tab) => tabs.includes(tab));

  return (
    <div className="flex flex-col gap-3">
      {status?.state === "unreachable" ? (
        <p className="mx-2 rounded-md border border-sidebar-border/60 p-3 text-sidebar-muted-foreground text-xs">
          {gt`Couldn't reach your org's Messaging server.`}
        </p>
      ) : null}
      {environmentId !== null && status?.state === "connected" ? (
        <SidebarConversations
          environmentId={environmentId}
          onChat={pathname === CHAT_PATH}
          searchQuery={searchQuery}
          onNavigate={onNavigate}
        />
      ) : null}
      {manage.length > 0 ? (
        <div>
          <p className="px-2 pt-1 pb-0.5 text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">{gt`Manage`}</p>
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
  searchQuery,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly onChat: boolean;
  readonly searchQuery: string;
  readonly onNavigate: () => void;
}) {
  const messages = useMessages();
  const openDialog = useOpenMessagingDialog();
  const search = useSearch({ strict: false }) as { readonly c?: string };
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
    messages,
  );
  if (overview.data === null) return null;
  const selected = onChat ? parseConversationKey(search.c) : null;

  return (
    <TeamRelayConversationList
      environmentId={environmentId}
      overview={overview.data}
      selected={selected}
      searchQuery={searchQuery}
      onSelect={onNavigate}
      onDialog={(dialog) => {
        onNavigate();
        openDialog(dialog);
      }}
    />
  );
}
