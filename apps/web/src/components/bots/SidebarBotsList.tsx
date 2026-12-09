import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  teamRelayBotState,
  teamRelayConversationKey,
  type Bot,
  type BotId,
  type EnvironmentId,
  type TeamRelayBot,
} from "@t3tools/contracts";
import { Link, useMatches, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  PlusIcon,
  SearchIcon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { botsEnvironment } from "~/state/bots";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Button } from "../ui/button";
import { SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { BotAvatar, botPreviewText, buildBotRouteParams } from "./botPresentation";

export function SidebarBotsHeader({
  searchQuery,
  onSearchQueryChange,
  onNewBot,
}: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly onNewBot: () => void;
}) {
  const gt = useGT();
  const isSearching = searchQuery.trim().length > 0;
  return (
    <div className="flex items-center gap-1">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          nativeInput
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          placeholder={gt({ context: "search bots placeholder" })`Search bots`}
          aria-label={gt`Search bots`}
          className="min-w-0 flex-1"
        />
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear bot search`}
            onClick={() => onSearchQueryChange("")}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">
        <SidebarHeaderIconButton label={gt`New bot`} onClick={onNewBot}>
          <SquarePenIcon />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}

/** Grok-Bot-inspired bot list rendered inside T3 Code's native sidebar. */
export function SidebarBotsList({
  environmentIds,
  environmentLabelById,
  searchQuery,
  onNewBot,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly searchQuery: string;
  readonly onNewBot: () => void;
}) {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const activeRoute = useMatches({
    select: (matches) => {
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const params = matches[index]?.params as
          | { readonly environmentId?: string; readonly botId?: string }
          | undefined;
        if (params?.environmentId && params.botId) {
          return {
            environmentId: params.environmentId as EnvironmentId,
            botId: params.botId as BotId,
          };
        }
      }
      return null;
    },
  });
  const relayEnvironmentId = useTeamRelayChatEnvironmentId();
  const showEnvironmentLabels = environmentIds.length > 1;
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <div className="flex flex-1 flex-col gap-3">
      {environmentIds.map((environmentId) => (
        <EnvironmentBotsList
          key={environmentId}
          environmentId={environmentId}
          environmentLabel={
            showEnvironmentLabels ? (environmentLabelById.get(environmentId) ?? null) : null
          }
          activeBotId={activeRoute?.environmentId === environmentId ? activeRoute.botId : null}
          searchQuery={searchQuery}
          onSelect={closeMobile}
          onNewBot={onNewBot}
        />
      ))}
      {relayEnvironmentId !== null ? (
        <OrgRelayBotsSection
          environmentId={relayEnvironmentId}
          searchQuery={searchQuery}
          onSelect={closeMobile}
        />
      ) : null}
    </div>
  );
}

function EnvironmentBotsList({
  environmentId,
  environmentLabel,
  activeBotId,
  searchQuery,
  onSelect,
  onNewBot,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly activeBotId: BotId | null;
  readonly searchQuery: string;
  readonly onSelect: () => void;
  readonly onNewBot: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(botsEnvironment.list({ environmentId, input: {} }));
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const bots = query.data?.bots ?? [];
  const filtered =
    normalizedQuery === ""
      ? bots
      : bots.filter(
          (bot) =>
            bot.name.toLowerCase().includes(normalizedQuery) ||
            bot.instructions.toLowerCase().includes(normalizedQuery) ||
            bot.modelSelection.model.toLowerCase().includes(normalizedQuery),
        );

  return (
    <div className="flex flex-col gap-0.5">
      {environmentLabel ? (
        <p className="px-2 pt-1 pb-0.5 text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
          {environmentLabel}
        </p>
      ) : null}
      {query.data === null && query.isPending ? (
        <div className="grid gap-1.5 px-2 py-1">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : query.data === null ? (
        <p className="px-2 py-3 text-xs text-sidebar-muted-foreground">
          {query.error ?? gt`Could not load bots`}
        </p>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
          <span>{normalizedQuery === "" ? <T>No bots yet</T> : <T>No matching bots</T>}</span>
          {normalizedQuery === "" ? (
            <button
              type="button"
              onClick={onNewBot}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <PlusIcon className="-mx-0.5 size-3" />
              <T>New bot</T>
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-0.5" role="list" aria-label={gt`Bots`}>
          {filtered.map((bot) => (
            <SidebarBotRow
              key={bot.id}
              environmentId={environmentId}
              bot={bot}
              isActive={activeBotId === bot.id}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function SidebarBotRow({
  environmentId,
  bot,
  isActive,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly isActive: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const threadRef =
    bot.latestThreadId === undefined ? null : scopeThreadRef(environmentId, bot.latestThreadId);
  const threadShell = useQuietThreadShell(threadRef);
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const lastVisitedAt = useUiStateStore((store) =>
    threadKey === null ? undefined : store.threadLastVisitedAtById[threadKey],
  );
  const working = threadShell !== null && isThreadWorking(threadShell);
  const unread =
    threadShell !== null && !isActive && hasUnseenCompletion({ ...threadShell, lastVisitedAt });
  const preview = botPreviewText(bot);

  return (
    <li className="list-none">
      <Link
        to="/bots/$environmentId/$botId"
        params={buildBotRouteParams(environmentId, bot.id)}
        onClick={onSelect}
        className={cn(
          "group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
      >
        <BotAvatar seed={bot.id} enabled={bot.enabled} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "truncate text-sm font-medium",
                !bot.enabled && "text-sidebar-muted-foreground",
              )}
            >
              {bot.name}
            </span>
            {bot.kind === "team" ? (
              <UsersIcon
                aria-label={gt`Team bot`}
                className="size-3 shrink-0 text-sidebar-muted-foreground"
              />
            ) : null}
            {!bot.enabled ? (
              <span className="ms-auto shrink-0 text-2xs text-sidebar-muted-foreground">
                <T>Off</T>
              </span>
            ) : working ? (
              <span
                aria-label={gt`Working`}
                className="ms-auto size-2 shrink-0 rounded-full bg-warning"
              />
            ) : unread ? (
              <span
                aria-label={gt`Unread`}
                className="ms-auto size-2 shrink-0 rounded-full bg-info"
              />
            ) : null}
          </div>
          <p className="truncate text-xs text-sidebar-muted-foreground">{preview}</p>
        </div>
      </Link>
    </li>
  );
}

function OrgRelayBotsSection({
  environmentId,
  searchQuery,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly searchQuery: string;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const status = useEnvironmentQuery(
    teamRelayEnvironment.status({ environmentId, input: {} }),
    messages,
  );
  const isConnected = status.data?.state === "connected";
  const relayBots = useEnvironmentQuery(
    isConnected ? teamRelayEnvironment.bots({ environmentId, input: {} }) : null,
    messages,
  );
  const canMessage = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const chatAction = useAtomCommand(teamRelayEnvironment.chatAction, {
    label: "start a Team Relay DM with a bot",
  });

  if (!isConnected) return null;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const liveTeamBots = (relayBots.data ?? []).filter(
    (bot) =>
      bot.kind === "team" &&
      teamRelayBotState(bot) === "live" &&
      (normalizedQuery === "" || bot.name.toLowerCase().includes(normalizedQuery)),
  );
  if (liveTeamBots.length === 0) return null;

  const openDm = async (bot: TeamRelayBot) => {
    if (!canMessage) return;
    onSelect();
    const result = await chatAction({
      environmentId,
      input: { _tag: "startDm", people: [bot.pubkey] },
    });
    if (result._tag !== "Success") return;
    const groupId = result.value.groupId;
    if (groupId) {
      void navigate({
        to: "/comms/chat",
        search: { c: teamRelayConversationKey({ _tag: "group", groupId }) },
      });
    }
  };

  return (
    <div className="flex flex-col gap-0.5 border-t border-sidebar-border/60 pt-2">
      <div className="flex items-center justify-between px-2 pb-0.5">
        <span className="text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
          <T>Org team bots</T>
        </span>
        <Link
          to="/comms/bots"
          onClick={onSelect}
          className="inline-flex items-center gap-0.5 text-2xs text-sidebar-muted-foreground hover:text-sidebar-foreground"
        >
          <T>Comms</T>
          <ArrowUpRightIcon className="size-2.5" />
        </Link>
      </div>
      <ul className="flex flex-col gap-0.5" role="list" aria-label={gt`Org team bots`}>
        {liveTeamBots.map((bot) => (
          <li key={bot.pubkey} className="list-none">
            <button
              type="button"
              disabled={!canMessage}
              onClick={() => void openDm(bot)}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <BotAvatar seed={bot.pubkey} size="xs" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium">{bot.name}</span>
              <UsersIcon aria-hidden className="size-3 shrink-0 text-sidebar-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
