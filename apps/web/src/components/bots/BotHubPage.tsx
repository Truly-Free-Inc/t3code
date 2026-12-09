import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { botFailure } from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { Bot, BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  Clock3Icon,
  CopyIcon,
  SlidersHorizontalIcon,
  SquareMenuIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { ComposerHandleContext } from "~/composerHandleContext";
import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { SideChatParentPanel } from "~/lib/sideChatPane";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { botsEnvironment } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { BotSkillsPanel } from "../settings/BotSkillsPanel";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Skeleton } from "../ui/skeleton";
import { Toggle } from "../ui/toggle";
import { ToggleGroup, Toggle as ToggleGroupItem } from "../ui/toggle-group";
import { BotComposer } from "./BotComposer";
import { BotDetailsCard } from "./BotDetailsCard";
import { BotEditorForm, botToDraft } from "./BotEditorForm";
import {
  BotAvatar,
  buildBotRouteParams,
  parseBotDrawerSection,
  type BotDrawerSection,
} from "./botPresentation";
import { BotRoutinesTab } from "./BotRoutinesTab";

const DRAWER_LABELS = {
  routines: msg({ context: "bot drawer section" })`Routines`,
  skills: msg({ context: "bot drawer section" })`Skills`,
  tools: msg({ context: "bot drawer section" })`Tools`,
  settings: msg({ context: "bot drawer section" })`Settings`,
} as const satisfies Record<BotDrawerSection, unknown>;

export function BotHubPage({
  environmentId,
  botId,
  drawerSection,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly drawerSection: BotDrawerSection | null;
}) {
  const gt = useGT();
  const botsQuery = useEnvironmentQuery(botsEnvironment.list({ environmentId, input: {} }));
  const bot = botsQuery.data?.bots.find((entry) => entry.id === botId) ?? null;

  if (botsQuery.data === null && botsQuery.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <Skeleton className="h-5 w-40" />
        </WorkspacePageHeader>
        <div className="grid gap-3 p-6">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }

  if (bot === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Bots breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Bots</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Bot not found</T>
            </EmptyTitle>
            <EmptyDescription>
              {botsQuery.error ?? gt`This bot may have been deleted or belongs to another server.`}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" render={<Link to="/bots" />}>
              <T>Back to Bots</T>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <BotHubBody
      key={`${environmentId}:${bot.id}`}
      environmentId={environmentId}
      bot={bot}
      drawerSection={drawerSection}
    />
  );
}

function BotHubBody({
  environmentId,
  bot,
  drawerSection,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly drawerSection: BotDrawerSection | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const canOperate = useAtomValue(botsEnvironment.upsert.permissionAtom(environmentId));
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [chatOverride, setChatOverride] = useState<
    { readonly mode: "new" } | { readonly mode: "thread"; readonly threadId: ThreadId } | null
  >(null);

  const setDrawerSection = (next: BotDrawerSection | null) => {
    void navigate({
      to: "/bots/$environmentId/$botId",
      params: buildBotRouteParams(environmentId, bot.id),
      search: next === null ? {} : { tab: next },
      replace: true,
    });
  };

  const activeThreadId =
    chatOverride?.mode === "new" ? null : (chatOverride?.threadId ?? bot.latestThreadId ?? null);

  return (
    <div {...workspaceAreaProps("chat", 1)} className="flex min-h-0 flex-1 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="relative bg-background">
        <div className="flex min-w-0 items-center gap-2">
          <BotAvatar seed={bot.id} enabled={bot.enabled} size="xs" />
          <WorkspaceBreadcrumb ariaLabel={gt`Bot breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">{bot.name}</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {!bot.enabled ? (
            <Badge variant="outline">
              <T>Off</T>
            </Badge>
          ) : null}
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            render={
              <Toggle
                className="relative shrink-0 [-webkit-app-region:no-drag]"
                pressed={detailsOpen}
                onPressedChange={(pressed) => setDetailsOpen(Boolean(pressed))}
                aria-label={gt`Toggle bot details panel`}
                variant="ghost"
                size="sm"
              >
                <SquareMenuIcon className="size-4" />
              </Toggle>
            }
            label={gt`Toggle bot details`}
            side="bottom"
          />
        </div>
      </WorkspacePageHeader>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <BotChatCanvas
          environmentId={environmentId}
          bot={bot}
          activeThreadId={activeThreadId}
          canOperate={canOperate}
          onStartedThread={(threadId) => setChatOverride({ mode: "thread", threadId })}
          onResumeLatest={
            chatOverride?.mode === "new" && bot.latestThreadId
              ? () => setChatOverride(null)
              : undefined
          }
        />

        {detailsOpen ? (
          <BotDetailsCard
            environmentId={environmentId}
            bot={bot}
            activeThreadId={activeThreadId}
            activeSection={drawerSection}
            onOpenSection={(section) => setDrawerSection(section)}
            onNewChat={() => setChatOverride({ mode: "new" })}
          />
        ) : null}
      </div>

      <Sheet
        open={drawerSection !== null}
        onOpenChange={(open) => {
          if (!open) setDrawerSection(null);
        }}
      >
        <SheetPopup side="right" variant="inset" className="max-w-2xl">
          {drawerSection !== null ? (
            <>
              <div className="border-b border-border/60">
                <SheetHeader>
                  <div className="flex min-w-0 items-center gap-2 pe-8">
                    <BotAvatar seed={bot.id} enabled={bot.enabled} size="xs" />
                    <SheetTitle>
                      <span className="block truncate">{bot.name}</span>
                    </SheetTitle>
                  </div>
                  <ToggleGroup
                    aria-label={gt`Bot sections`}
                    className="mt-1 w-full *:flex-1"
                    value={[drawerSection]}
                    onValueChange={(next) => {
                      const picked = parseBotDrawerSection(next[0]);
                      if (picked !== null) setDrawerSection(picked);
                    }}
                  >
                    <ToggleGroupItem value="routines">
                      <Clock3Icon className="size-3.5" />
                      <span>{messages(DRAWER_LABELS.routines)}</span>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="skills">
                      <BookOpenIcon className="size-3.5" />
                      <span>{messages(DRAWER_LABELS.skills)}</span>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="tools">
                      <WrenchIcon className="size-3.5" />
                      <span>{messages(DRAWER_LABELS.tools)}</span>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="settings">
                      <SlidersHorizontalIcon className="size-3.5" />
                      <span>{messages(DRAWER_LABELS.settings)}</span>
                    </ToggleGroupItem>
                  </ToggleGroup>
                </SheetHeader>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {drawerSection === "routines" ? (
                  <BotRoutinesTab environmentId={environmentId} bot={bot} />
                ) : drawerSection === "skills" ? (
                  <SettingsSection
                    id="bot-skills-section"
                    title={gt`Skills and behaviours`}
                    description={gt`Versioned Claude skills this bot loads, pending proposals waiting for your review, and built-in behaviours.`}
                  >
                    <div className="px-3 py-3 sm:px-4">
                      <BotSkillsPanel
                        environmentId={environmentId}
                        botId={bot.id}
                        canOperate={canOperate}
                      />
                    </div>
                  </SettingsSection>
                ) : drawerSection === "tools" ? (
                  <BotToolsSection
                    environmentId={environmentId}
                    bot={bot}
                    onEditSettings={() => setDrawerSection("settings")}
                  />
                ) : (
                  <BotSettingsSection
                    environmentId={environmentId}
                    bot={bot}
                    canOperate={canOperate}
                  />
                )}
              </div>
            </>
          ) : null}
        </SheetPopup>
      </Sheet>
    </div>
  );
}

function BotChatCanvas({
  environmentId,
  bot,
  activeThreadId,
  canOperate,
  onStartedThread,
  onResumeLatest,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly activeThreadId: ThreadId | null;
  readonly canOperate: boolean;
  readonly onStartedThread: (threadId: ThreadId) => void;
  readonly onResumeLatest?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  if (activeThreadId !== null) {
    const threadRef = scopeThreadRef(environmentId, activeThreadId);
    const openFullThread = () => {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    };
    const panel: SideChatParentPanel = {
      hostRef: threadRef,
      openToolDiff: openFullThread,
      runShellCommand: openFullThread,
    };
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <ChatView
              key={`${environmentId}:${activeThreadId}`}
              environmentId={environmentId}
              threadId={activeThreadId}
              routeKind="server"
              embedded={panel}
              hideModelPicker
            />
          </ComposerHandleContext>
        </BackgroundThreadContext>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <BotAvatar seed={bot.id} enabled={bot.enabled} size="lg" className="mb-3" />
        <h2 className="text-base font-medium text-foreground">{bot.name}</h2>
        <p className="mt-1 max-w-md whitespace-pre-line text-sm text-muted-foreground line-clamp-3">
          {bot.instructions.trim() !== ""
            ? bot.instructions.trim()
            : gt`Send a message to start a fenced conversation with this bot. It asks before any write.`}
        </p>
        {onResumeLatest ? (
          <Button size="xs" variant="ghost" className="mt-3" onClick={onResumeLatest}>
            <T>Back to latest chat</T>
          </Button>
        ) : null}
        {!bot.enabled ? (
          <p className="mt-3 text-xs text-muted-foreground">
            <T>This bot is turned off. Enable it in Bot details to start a conversation.</T>
          </p>
        ) : null}
      </div>

      <BotComposer
        environmentId={environmentId}
        bot={bot}
        canOperate={canOperate}
        onStartedThread={onStartedThread}
      />
    </div>
  );
}

function BotToolsSection({
  environmentId,
  bot,
  onEditSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly onEditSettings: () => void;
}) {
  const gt = useGT();
  const relayEnvId = useTeamRelayChatEnvironmentId();
  const { copyToClipboard } = useCopyToClipboard();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const slackCommand = `t3 bot-connect slack ${bot.id}`;
  const gmailCommand = `t3 bot-connect gmail ${bot.id}`;

  const copyCmd = (key: string, command: string) => {
    copyToClipboard(command, undefined);
    setCopiedKey(key);
  };

  return (
    <div className="grid gap-8">
      <SettingsSection
        id="bot-tool-policy"
        title={gt`Tool fence and MCP servers`}
        description={gt`A bot may only call tools matched by an allow glob and not excluded by deny. MCP servers not attached here are invisible to the bot.`}
        headerAction={
          <Button size="xs" variant="outline" onClick={onEditSettings}>
            <T>Edit in Settings</T>
          </Button>
        }
      >
        <SettingsRow
          title={gt`Attached MCP servers`}
          description={
            bot.toolPolicy.mcpServers.length === 0 ? (
              gt`None attached`
            ) : (
              <span className="mt-1 flex flex-wrap gap-1.5">
                {bot.toolPolicy.mcpServers.map((server) => (
                  <Badge key={server} variant="outline">
                    {server}
                  </Badge>
                ))}
              </span>
            )
          }
        />
        <SettingsRow
          title={gt`Allowed tools`}
          description={
            bot.toolPolicy.allow.length === 0 ? (
              gt`None allowed (bot can only reply in text)`
            ) : (
              <span className="mt-1 flex flex-wrap gap-1.5">
                {bot.toolPolicy.allow.map((glob) => (
                  <Badge key={glob} variant="outline">
                    {glob}
                  </Badge>
                ))}
              </span>
            )
          }
        />
        <SettingsRow
          title={gt`Denied tools`}
          description={
            bot.toolPolicy.deny.length === 0 ? (
              gt`None explicitly denied`
            ) : (
              <span className="mt-1 flex flex-wrap gap-1.5">
                {bot.toolPolicy.deny.map((glob) => (
                  <Badge key={glob} variant="outline">
                    {glob}
                  </Badge>
                ))}
              </span>
            )
          }
        />
        <SettingsRow
          title={gt`MCP gateway`}
          description={
            bot.gateway
              ? gt`Connected as "${{ name: bot.gateway.name }}" (${{ url: bot.gateway.mcpUrl }}). Each turn exchanges bot credentials for a short-lived token in the asker's name.`
              : gt`Not configured. Enable Gateway in Settings to reach an OAuth token-exchange MCP server on behalf of whoever asked.`
          }
          control={
            <Badge variant={bot.gateway ? "success" : "outline"}>
              {bot.gateway ? <T>Configured</T> : <T>Off</T>}
            </Badge>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="bot-channels"
        title={gt`Channels and connectors`}
        description={gt`Where this bot receives messages, posts replies, and watches for event triggers.`}
      >
        <SettingsRow
          title={gt`T3 Code`}
          description={gt`Always available from this workspace. Approvals for turns you start appear inline here.`}
          control={
            <Badge variant="success">
              <T>Active</T>
            </Badge>
          }
        />
        <SettingsRow
          title={gt`Team Relay`}
          description={
            relayEnvId !== null
              ? bot.kind === "team"
                ? gt`Team bots wait for a relay Admin to approve them before teammates can message them in Comms.`
                : gt`Personal bots stay private to you on this server.`
              : gt`Turn on Team Relay in Settings → Labs to share team bots with your organization.`
          }
          control={
            relayEnvId !== null ? (
              <Button size="xs" variant="outline" render={<Link to="/comms/bots" />}>
                <T>Comms → Bots</T>
              </Button>
            ) : (
              <Button size="xs" variant="outline" render={<Link to="/settings/labs" />}>
                <T>Settings → Labs</T>
              </Button>
            )
          }
        />
        <SettingsRow
          title={gt`Slack app`}
          description={gt`Connect a dedicated Slack Socket Mode app for this bot on host ${{ env: environmentId.slice(0, 8) }} by piping its credentials JSON to the CLI command.`}
          control={
            <Button size="xs" variant="outline" onClick={() => copyCmd("slack", slackCommand)}>
              <CopyIcon className="size-3" />
              {copiedKey === "slack" ? <T>Copied</T> : <T>Copy CLI command</T>}
            </Button>
          }
        >
          <code className="mt-1.5 block overflow-x-auto rounded bg-muted/50 px-2 py-1 font-mono text-xs text-muted-foreground">
            {slackCommand}
          </code>
        </SettingsRow>
        <SettingsRow
          title={gt`Google mailbox (Gmail)`}
          description={gt`Watch a dedicated Google mailbox for gmail_received routines by piping the service-account JSON to the CLI command on the bot's host.`}
          control={
            <Button size="xs" variant="outline" onClick={() => copyCmd("gmail", gmailCommand)}>
              <CopyIcon className="size-3" />
              {copiedKey === "gmail" ? <T>Copied</T> : <T>Copy CLI command</T>}
            </Button>
          }
        >
          <code className="mt-1.5 block overflow-x-auto rounded bg-muted/50 px-2 py-1 font-mono text-xs text-muted-foreground">
            {gmailCommand}
          </code>
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}

function BotSettingsSection({
  environmentId,
  bot,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const remove = useAtomCommand(botsEnvironment.delete, {
    label: "delete bot",
    reportFailure: false,
  });
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);

  const deleteBot = async () => {
    const text = `${gt`Delete "${{ name: bot.name }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(text, { variant: "destructive" })) ?? window.confirm(text);
    if (!confirmed) return;
    setDeleteFailure(null);
    const result = await remove({ environmentId, input: { id: bot.id } });
    if (result._tag !== "Success") {
      setDeleteFailure(botFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
      return;
    }
    void navigate({ to: "/bots", replace: true });
  };

  return (
    <div className="grid gap-8">
      <SettingsSection
        id="bot-configuration"
        title={gt`Configuration`}
        description={gt`Identity, instructions, Claude model, wake triggers, tool fence and MCP gateway.`}
      >
        <BotEditorForm
          key={`${bot.id}:${bot.updatedAt}`}
          environmentId={environmentId}
          initial={botToDraft(bot)}
          showCancel={false}
          saveLabel={gt`Save changes`}
        />
      </SettingsSection>

      <SettingsSection id="bot-danger-zone" title={gt`Danger zone`}>
        {deleteFailure ? (
          <p role="alert" className="px-3 py-2 text-sm text-destructive sm:px-4">
            {deleteFailure}
          </p>
        ) : null}
        <SettingsRow
          title={gt`Delete ${{ name: bot.name }}`}
          description={gt`Stops running turns and removes this bot. Past conversation threads remain archived and fenced.`}
          control={
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={!canOperate}
              onClick={() => void deleteBot()}
            >
              <Trash2Icon className="size-3.5" />
              <T>Delete bot</T>
            </Button>
          }
        />
      </SettingsSection>
    </div>
  );
}
