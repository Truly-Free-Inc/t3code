import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { botFailure } from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { Bot, BotUpsertInput, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  Clock3Icon,
  CpuIcon,
  ExternalLinkIcon,
  FolderIcon,
  MessagesSquareIcon,
  PowerIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { botsEnvironment } from "~/state/bots";
import { useProject } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { spendText } from "../comms/comms.logic";
import { useTeamRelayChatEnvironmentId } from "../teamRelay/teamRelayAvailability";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import type { BotDrawerSection } from "./botPresentation";

/**
 * Floating right-side widget matching T3 Code's native ThreadDetailsCard: houses a bot's live
 * status toggle, model/project summary, and one-click entries for routines, skills, tools and
 * settings.
 */
export function BotDetailsCard({
  environmentId,
  bot,
  activeThreadId,
  activeSection,
  onOpenSection,
  onNewChat,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly activeThreadId: ThreadId | null;
  readonly activeSection: BotDrawerSection | null;
  readonly onOpenSection: (section: BotDrawerSection) => void;
  readonly onNewChat: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const detailsArea = workspaceAreaProps("details", 3, gt`Bot details`);
  const project = useProject({ environmentId, projectId: bot.projectId });
  const canOperate = useAtomValue(botsEnvironment.upsert.permissionAtom(environmentId));
  const setEnabled = useAtomCommand(botsEnvironment.setEnabled, {
    label: "toggle bot enabled",
    reportFailure: false,
  });
  const upsert = useAtomCommand(botsEnvironment.upsert, {
    label: "use brain folder",
    reportFailure: false,
  });
  const routines = useEnvironmentQuery(
    botsEnvironment.routines({ environmentId, input: { botId: bot.id } }),
  );
  const skills = useEnvironmentQuery(
    botsEnvironment.skills({ environmentId, input: { botId: bot.id } }),
  );
  const relayEnvId = useTeamRelayChatEnvironmentId();
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [migratingBrain, setMigratingBrain] = useState(false);
  const { copyToClipboard: copyBrainPath, isCopied: isBrainPathCopied } = useCopyToClipboard();
  const brainPath = bot.brainPath ?? null;

  const routineData = routines.data;
  const routineCount = routineData?.routines.length ?? 0;
  const routineHasIssue =
    routineData !== null && (routineData.health !== "ok" || routineData.pause !== null);

  const skillList = skills.data?.skills ?? [];
  const activeSkillCount = skillList.filter((skill) => skill.acceptedVersion !== null).length;
  const pendingSkillCount = skillList.reduce(
    (sum, skill) => sum + skill.versions.filter((version) => version.status === "pending").length,
    0,
  );

  const toolCount = bot.toolPolicy.mcpServers.length + (bot.gateway ? 1 : 0);

  const handleToggleEnabled = async (checked: boolean) => {
    setToggleError(null);
    const result = await setEnabled({
      environmentId,
      input: { id: bot.id, enabled: checked },
    });
    if (result._tag !== "Success") {
      setToggleError(botFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
    }
  };

  const handleUseBrainFolder = async () => {
    if (!canOperate || migratingBrain) return;
    setToggleError(null);
    setMigratingBrain(true);
    const input: BotUpsertInput = {
      id: bot.id,
      name: bot.name,
      kind: bot.kind,
      instructions: bot.instructions,
      modelSelection: bot.modelSelection,
      runtimeMode: bot.runtimeMode,
      toolPolicy: bot.toolPolicy,
      wake: bot.wake,
      enabled: bot.enabled,
    };
    const result = await upsert({ environmentId, input });
    setMigratingBrain(false);
    if (result._tag !== "Success") {
      setToggleError(botFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
    }
  };

  const hasActions = activeThreadId !== null || relayEnvId !== null;

  return (
    <aside
      {...detailsArea}
      data-thread-details-panel="inline"
      className="absolute top-3 right-3 z-20 w-[min(var(--thread-details-panel-width),calc(100%-1.5rem))] max-h-[calc(100%-1.5rem)]"
    >
      <div
        data-thread-details-card
        className="dropdown-glass isolate contain-paint grid max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl"
      >
        <ScrollArea scrollFade className="min-h-0">
          <div>
            <ThreadDetailsSection
              headingId={`bot-details-identity-${bot.id}`}
              title={gt`Bot`}
              showHeading={false}
              separated={false}
            >
              <div className="flex flex-col">
                <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
                  <PowerIcon
                    aria-hidden
                    className={cn(
                      THREAD_DETAILS_PANEL_ICON_CLASS,
                      bot.enabled ? "text-success" : "text-muted-foreground",
                    )}
                  />
                  <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    {bot.enabled ? <T>Active</T> : <T>Off</T>}
                  </span>
                  <Switch
                    checked={bot.enabled}
                    disabled={!canOperate}
                    onCheckedChange={(checked) => void handleToggleEnabled(Boolean(checked))}
                    aria-label={gt`Enable ${{ name: bot.name }}`}
                  />
                </div>

                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenSection("settings")}
                >
                  <CpuIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate font-mono text-xs",
                      THREAD_DETAILS_PANEL_LABEL_CLASS,
                    )}
                  >
                    {bot.modelSelection.model}
                  </span>
                </ThreadDetailsControl>

                {brainPath !== null ? (
                  <SharedTooltipTrigger
                    render={
                      <ThreadDetailsControl
                        variant="ghost"
                        size="sm"
                        aria-label={gt`Copy brain folder path`}
                        onClick={() => copyBrainPath(brainPath, undefined)}
                      >
                        {isBrainPathCopied ? (
                          <CheckIcon
                            aria-hidden
                            className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-success")}
                          />
                        ) : (
                          <BrainIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        )}
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate font-mono text-xs",
                            THREAD_DETAILS_PANEL_LABEL_CLASS,
                          )}
                        >
                          {fileBasename(brainPath)}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                          {isBrainPathCopied ? (
                            <T>Copied</T>
                          ) : bot.kind === "team" ? (
                            <>
                              <UsersIcon aria-hidden className="size-3" />
                              <T>Team</T>
                            </>
                          ) : (
                            <T>Personal</T>
                          )}
                        </span>
                      </ThreadDetailsControl>
                    }
                    label={brainPath}
                    side="left"
                  />
                ) : (
                  <>
                    <ThreadDetailsControl
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenSection("settings")}
                    >
                      <FolderIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                      <span
                        className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}
                      >
                        {project?.title ?? bot.projectId}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                        {bot.kind === "team" ? (
                          <>
                            <UsersIcon aria-hidden className="size-3" />
                            <T>Team</T>
                          </>
                        ) : (
                          <T>Personal</T>
                        )}
                      </span>
                    </ThreadDetailsControl>
                    {canOperate ? (
                      <ThreadDetailsControl
                        variant="ghost"
                        size="sm"
                        disabled={migratingBrain}
                        onClick={() => void handleUseBrainFolder()}
                      >
                        <BrainIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate",
                            THREAD_DETAILS_PANEL_LABEL_CLASS,
                          )}
                        >
                          {migratingBrain ? (
                            <T>Switching to brain folder...</T>
                          ) : (
                            <T>Use brain folder</T>
                          )}
                        </span>
                      </ThreadDetailsControl>
                    ) : null}
                  </>
                )}
                {toggleError ? (
                  <p role="alert" className="px-2.5 pb-1 text-2xs text-destructive">
                    {toggleError}
                  </p>
                ) : null}
              </div>
            </ThreadDetailsSection>

            <ThreadDetailsSection
              headingId={`bot-details-manage-${bot.id}`}
              title={gt`Configuration`}
              showHeading={false}
            >
              <div className="flex flex-col">
                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  data-pressed={activeSection === "routines" || undefined}
                  onClick={() => onOpenSection("routines")}
                >
                  <Clock3Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Routines</T>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                    {routineHasIssue ? (
                      <span
                        aria-label={gt`Routine needs attention`}
                        className="size-1.5 rounded-full bg-warning"
                      />
                    ) : null}
                    {routineData ? (
                      <span>
                        {routineCount > 0
                          ? routineCount
                          : spendText(routineData.spentTodayUsd, null, messages)}
                      </span>
                    ) : null}
                    <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
                  </span>
                </ThreadDetailsControl>

                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  data-pressed={activeSection === "skills" || undefined}
                  onClick={() => onOpenSection("skills")}
                >
                  <BookOpenIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Skills</T>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                    {pendingSkillCount > 0 ? (
                      <span
                        aria-label={gt`Pending skill proposals`}
                        className="size-1.5 rounded-full bg-warning"
                      />
                    ) : null}
                    {skills.data !== null && activeSkillCount > 0 ? (
                      <span>{activeSkillCount}</span>
                    ) : null}
                    <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
                  </span>
                </ThreadDetailsControl>

                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  data-pressed={activeSection === "tools" || undefined}
                  onClick={() => onOpenSection("tools")}
                >
                  <WrenchIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Tools & channels</T>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                    {toolCount > 0 ? <span>{toolCount}</span> : null}
                    <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
                  </span>
                </ThreadDetailsControl>

                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  data-pressed={activeSection === "settings" || undefined}
                  onClick={() => onOpenSection("settings")}
                >
                  <SlidersHorizontalIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Bot settings</T>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
                </ThreadDetailsControl>
              </div>
            </ThreadDetailsSection>

            {hasActions ? (
              <ThreadDetailsSection
                headingId={`bot-details-actions-${bot.id}`}
                title={gt`Actions`}
                showHeading={false}
              >
                <div className="flex flex-col">
                  {activeThreadId !== null ? (
                    <>
                      <ThreadDetailsControl variant="ghost" size="sm" onClick={onNewChat}>
                        <SquarePenIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate",
                            THREAD_DETAILS_PANEL_LABEL_CLASS,
                          )}
                        >
                          <T>New chat</T>
                        </span>
                      </ThreadDetailsControl>
                      <ThreadDetailsControl
                        variant="ghost"
                        size="sm"
                        render={
                          <Link
                            to="/$environmentId/$threadId"
                            params={buildThreadRouteParams(
                              scopeThreadRef(environmentId, activeThreadId),
                            )}
                          />
                        }
                      >
                        <ExternalLinkIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate",
                            THREAD_DETAILS_PANEL_LABEL_CLASS,
                          )}
                        >
                          <T>Open full thread</T>
                        </span>
                      </ThreadDetailsControl>
                    </>
                  ) : null}
                  {relayEnvId !== null ? (
                    <ThreadDetailsControl
                      variant="ghost"
                      size="sm"
                      render={<Link to="/comms/bots" />}
                    >
                      <MessagesSquareIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                      <span
                        className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}
                      >
                        <T>Comms → Bots</T>
                      </span>
                    </ThreadDetailsControl>
                  ) : null}
                </div>
              </ThreadDetailsSection>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </aside>
  );
}
