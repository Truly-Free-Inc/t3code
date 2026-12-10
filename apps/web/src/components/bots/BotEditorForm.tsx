import { useAtomValue } from "@effect/atom-react";
import { botFailure } from "@t3tools/client-runtime/state/bots";
import { isBotsProject } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  Bot,
  BotGatewayInput,
  BotId,
  BotKind,
  BotUpsertInput,
  EnvironmentId,
  ModelSelection,
  ProjectId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { T, msg, useGT, useMessages } from "gt-react";
import { BrainIcon, FolderIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { botsEnvironment } from "../../state/bots";
import { useProjects } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";

const CLAUDE_DRIVER = "claudeAgent";

const BRAIN_FILES_GLOBS = ["Read", "Write", "Edit", "Glob", "Grep"] as const;
const DEDICATED_BROWSER_GLOBS = ["mcp__t3-code__preview_*"] as const;
const DELEGATE_SUBAGENTS_GLOBS = [
  "mcp__t3-code__orchestrator_capabilities",
  "mcp__t3-code__delegate_task",
  "mcp__t3-code__task_status",
  "mcp__t3-code__task_cancel",
] as const;
const MANAGE_ROUTINES_GLOBS = ["mcp__t3-code__bot_routines"] as const;

const CAPABILITY_PRESETS = [
  {
    id: "brainFiles",
    label: msg("Brain files"),
    description: msg("Read and edit notes, memory, and workspace files"),
    globs: BRAIN_FILES_GLOBS,
  },
  {
    id: "dedicatedBrowser",
    label: msg("Dedicated browser"),
    description: msg("Use this bot's persistent browser profile"),
    globs: DEDICATED_BROWSER_GLOBS,
  },
  {
    id: "delegateSubagents",
    label: msg("Delegate sub-agents"),
    description: msg("Spawn and coordinate helper sub-agents"),
    globs: DELEGATE_SUBAGENTS_GLOBS,
  },
  {
    id: "manageRoutines",
    label: msg("Manage own routines"),
    description: msg("Create, update, and pause its own routines"),
    globs: MANAGE_ROUTINES_GLOBS,
  },
] as const;

const DEFAULT_BOT_ALLOW_GLOBS: ReadonlyArray<string> = [
  ...BRAIN_FILES_GLOBS,
  ...DEDICATED_BROWSER_GLOBS,
  ...DELEGATE_SUBAGENTS_GLOBS,
];

const splitLines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

const hasAllGlobs = (allowText: string, globs: ReadonlyArray<string>): boolean => {
  const existing = new Set(splitLines(allowText));
  return globs.every((glob) => existing.has(glob));
};

const applyCapabilityGlobs = (
  allowText: string,
  globs: ReadonlyArray<string>,
  enabled: boolean,
): string => {
  const lines = splitLines(allowText);
  if (enabled) {
    const existing = new Set(lines);
    const additions = globs.filter((glob) => !existing.has(glob));
    return [...lines, ...additions].join("\n");
  }
  const toRemove = new Set(globs);
  return lines.filter((line) => !toRemove.has(line)).join("\n");
};

const splitList = (value: string) =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");

export interface BotGatewayDraft {
  readonly name: string;
  readonly mcpUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  /** A new secret to store; empty keeps the stored one. */
  readonly clientSecret: string;
  readonly clientSecretSet: boolean;
  readonly subjectTokenType: string;
  /** `name=value`, one per line. */
  readonly extraParams: string;
  readonly ownerEmail: string;
}

export type BotWorkspaceMode = "brain" | "project";

export interface BotDraft {
  readonly id: BotId | null;
  readonly name: string;
  readonly kind: BotKind;
  readonly instructions: string;
  readonly modelSelection: ModelSelection | null;
  readonly workspaceMode: BotWorkspaceMode;
  readonly brainPath: string | null;
  readonly projectId: string;
  readonly allow: string;
  readonly deny: string;
  readonly mcpServers: string;
  readonly wakeMentions: boolean;
  readonly wakeDirectMessages: boolean;
  readonly wakeRoutines: boolean;
  readonly enabled: boolean;
  readonly gateway: BotGatewayDraft | null;
  /** The bot had a gateway when the editor opened, so turning it off removes it. */
  readonly hadGateway: boolean;
}

const EMPTY_GATEWAY: BotGatewayDraft = {
  name: "",
  mcpUrl: "",
  tokenUrl: "",
  clientId: "",
  clientSecret: "",
  clientSecretSet: false,
  subjectTokenType: "",
  extraParams: "",
  ownerEmail: "",
};

const parseParams = (value: string) =>
  splitLines(value).flatMap((line) => {
    const at = line.indexOf("=");
    return at <= 0 ? [] : [{ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }];
  });

const gatewayToDraft = (gateway: NonNullable<Bot["gateway"]>): BotGatewayDraft => ({
  name: gateway.name,
  mcpUrl: gateway.mcpUrl,
  tokenUrl: gateway.tokenUrl,
  clientId: gateway.clientId,
  clientSecret: "",
  clientSecretSet: gateway.clientSecretSet,
  subjectTokenType: gateway.subjectTokenType,
  extraParams: gateway.extraParams.map((param) => `${param.name}=${param.value}`).join("\n"),
  ownerEmail: gateway.ownerEmail ?? "",
});

const gatewayComplete = (gateway: BotGatewayDraft) =>
  [
    gateway.name,
    gateway.mcpUrl,
    gateway.tokenUrl,
    gateway.clientId,
    gateway.subjectTokenType,
  ].every((value) => value.trim() !== "") &&
  (gateway.clientSecretSet || gateway.clientSecret !== "");

const gatewayInput = (gateway: BotGatewayDraft): BotGatewayInput => ({
  name: gateway.name.trim(),
  mcpUrl: gateway.mcpUrl.trim(),
  tokenUrl: gateway.tokenUrl.trim(),
  clientId: gateway.clientId.trim(),
  subjectTokenType: gateway.subjectTokenType.trim(),
  extraParams: parseParams(gateway.extraParams),
  ...(gateway.ownerEmail.trim() === "" ? {} : { ownerEmail: gateway.ownerEmail.trim() }),
  ...(gateway.clientSecret === "" ? {} : { clientSecret: gateway.clientSecret }),
});

export const EMPTY_BOT_DRAFT: BotDraft = {
  id: null,
  name: "",
  kind: "personal",
  instructions: "",
  modelSelection: null,
  workspaceMode: "brain",
  brainPath: null,
  projectId: "",
  allow: DEFAULT_BOT_ALLOW_GLOBS.join("\n"),
  deny: "",
  mcpServers: "",
  wakeMentions: true,
  wakeDirectMessages: true,
  wakeRoutines: false,
  enabled: true,
  gateway: null,
  hadGateway: false,
};

export const botToDraft = (bot: Bot): BotDraft => ({
  id: bot.id,
  name: bot.name,
  kind: bot.kind,
  instructions: bot.instructions,
  modelSelection: bot.modelSelection,
  workspaceMode: bot.brainPath !== undefined ? "brain" : "project",
  brainPath: bot.brainPath ?? null,
  projectId: bot.brainPath !== undefined ? "" : bot.projectId,
  allow: bot.toolPolicy.allow.join("\n"),
  deny: bot.toolPolicy.deny.join("\n"),
  mcpServers: bot.toolPolicy.mcpServers.join(", "),
  wakeMentions: bot.wake.mentions,
  wakeDirectMessages: bot.wake.directMessages,
  wakeRoutines: bot.wake.routines,
  enabled: bot.enabled,
  gateway: bot.gateway === undefined ? null : gatewayToDraft(bot.gateway),
  hadGateway: bot.gateway !== undefined,
});

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  readonly label: string;
  readonly htmlFor: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

/** Shared create/edit form for a bot, reused across Settings, Comms, and the Bots workspace. */
export function BotEditorForm({
  environmentId,
  initial,
  onClose,
  onSaved,
  saveLabel,
  showCancel = true,
  className = "space-y-3 px-3 py-3 sm:px-4",
}: {
  readonly environmentId: EnvironmentId;
  readonly initial: BotDraft;
  readonly onClose?: () => void;
  readonly onSaved?: (bot: Bot) => void;
  readonly saveLabel?: string;
  readonly showCancel?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const canOperate = useAtomValue(botsEnvironment.upsert.permissionAtom(environmentId));
  const upsert = useAtomCommand(botsEnvironment.upsert, {
    label: "save bot",
    reportFailure: false,
  });
  const settings = useEnvironmentSettings(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const allProjects = useProjects();
  const projects = allProjects.filter(
    (project) =>
      project.environmentId === environmentId &&
      !isBotsProject(project, serverConfig?.botsWorkspaceRoot) &&
      (project.archivedAt == null || project.id === initial.projectId),
  );
  const selectedProjectId =
    draft.workspaceMode === "project" ? draft.projectId || projects[0]?.id || "" : "";
  const selectedProject =
    selectedProjectId !== ""
      ? projects.find((project) => project.id === selectedProjectId)
      : undefined;
  const configuredMcpNames = Array.from(
    new Set([
      ...Object.keys(settings.mcpServers ?? {}),
      ...Object.keys(
        selectedProject
          ? (settings.projectSettingsOverrides[selectedProject.id]?.mcpServers ?? {})
          : {},
      ),
    ]),
  ).toSorted();
  const activeMcpServers = splitList(draft.mcpServers);
  const toggleMcpServer = (name: string) => {
    const next = activeMcpServers.includes(name)
      ? activeMcpServers.filter((entry) => entry !== name)
      : [...activeMcpServers, name];
    set({ mcpServers: next.join(", ") });
  };
  // Bots run only on Claude, so no other provider is offered.
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  ).filter((entry) => entry.driverKind === CLAUDE_DRIVER);
  const picked = draft.modelSelection;
  const selection =
    picked && instanceEntries.some((entry) => entry.instanceId === picked.instanceId)
      ? picked
      : scheduledTaskDefaultModel(settings, selectedProject ?? null, instanceEntries);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId ?? null,
    selection?.model ?? "",
  );
  const set = (patch: Partial<BotDraft>) => {
    setSavedNote(false);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const canSave =
    canOperate &&
    !saving &&
    draft.name.trim() !== "" &&
    selection !== null &&
    (draft.workspaceMode === "brain" || selectedProjectId !== "") &&
    draft.instructions.length <= 20_000 &&
    (draft.gateway === null || gatewayComplete(draft.gateway));
  const setGateway = (patch: Partial<BotGatewayDraft>) => {
    setSavedNote(false);
    setDraft((current) => ({
      ...current,
      gateway: { ...(current.gateway ?? EMPTY_GATEWAY), ...patch },
    }));
  };

  const save = async () => {
    if (!canSave || selection === null) return;
    setFailure(null);
    setSavedNote(false);
    setSaving(true);
    const input: BotUpsertInput = {
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name.trim(),
      kind: draft.kind,
      instructions: draft.instructions,
      modelSelection: selection,
      runtimeMode: "approval-required",
      ...(draft.workspaceMode === "project"
        ? {
            projectId: selectedProjectId as ProjectId,
            workspaceStrategy: { type: "root" as const },
          }
        : {}),
      toolPolicy: {
        mcpServers: splitList(draft.mcpServers),
        allow: splitLines(draft.allow),
        deny: splitLines(draft.deny),
      },
      wake: {
        mentions: draft.wakeMentions,
        directMessages: draft.wakeDirectMessages,
        routines: draft.wakeRoutines,
      },
      enabled: draft.enabled,
      ...(draft.gateway !== null
        ? { gateway: gatewayInput(draft.gateway) }
        : draft.hadGateway
          ? { gateway: null }
          : {}),
    };
    const result = await upsert({ environmentId, input });
    setSaving(false);
    if (result._tag === "Success") {
      setSavedNote(true);
      onSaved?.(result.value.bot);
      onClose?.();
      return;
    }
    setFailure(botFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
  };

  return (
    <div className={className}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={gt`Name`} htmlFor="bot-name">
          <Input
            id="bot-name"
            disabled={!canOperate}
            value={draft.name}
            onChange={(event) => set({ name: event.currentTarget.value })}
          />
        </Field>
        <Field label={gt`Kind`} htmlFor="bot-kind">
          <Select
            disabled={!canOperate}
            value={draft.kind}
            onValueChange={(kind) => kind && set({ kind })}
          >
            <SelectTrigger size="sm" id="bot-kind">
              <SelectValue>
                {(kind: BotKind) => (kind === "team" ? gt`Team` : gt`Personal`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="personal">
                <T>Personal</T>
              </SelectItem>
              <SelectItem value="team">
                <T>Team</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </Field>
      </div>
      <Field label={gt`Instructions`} htmlFor="bot-instructions">
        <Textarea
          id="bot-instructions"
          disabled={!canOperate}
          className="max-h-64 overflow-y-auto"
          value={draft.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
        />
      </Field>
      <Field label={gt`Model`} htmlFor="bot-model">
        <ProviderModelPicker
          environmentId={environmentId}
          disabled={saving || !canOperate}
          activeInstanceId={selection?.instanceId ?? ("" as never)}
          model={selection?.model ?? ""}
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          isComposerOwned={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onInstanceModelChange={(instanceId, model) =>
            set({ modelSelection: createModelSelection(instanceId, model) })
          }
        />
      </Field>
      <div className="space-y-2.5 rounded-md border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">
            <T>Workspace</T>
          </p>
          <ToggleGroup
            aria-label={gt`Bot workspace`}
            disabled={!canOperate}
            value={[draft.workspaceMode]}
            onValueChange={(next) => {
              const mode = next[0];
              if (mode === "brain" || mode === "project") {
                set({ workspaceMode: mode });
              }
            }}
          >
            <ToggleGroupItem value="brain">
              <BrainIcon aria-hidden className="size-3.5" />
              <T>Dedicated brain folder</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="project">
              <FolderIcon aria-hidden className="size-3.5" />
              <T>Attached project</T>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        {draft.workspaceMode === "brain" ? (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              <T>
                Each bot gets its own folder with <code>MEMORY.md</code>, <code>notes/</code>, and{" "}
                <code>journal/</code> under T3's bots directory.
              </T>
            </p>
            {draft.brainPath ? (
              <code className="block overflow-x-auto rounded bg-muted/50 px-2 py-1 font-mono text-xs text-muted-foreground">
                {draft.brainPath}
              </code>
            ) : null}
          </div>
        ) : (
          <Field label={gt`Project`} htmlFor="bot-project">
            <Select
              disabled={!canOperate}
              value={selectedProjectId}
              onValueChange={(id) => set({ projectId: id ?? "" })}
            >
              <SelectTrigger size="sm" id="bot-project">
                <SelectValue placeholder={gt`Select a project`}>
                  {selectedProject?.title}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id} label={project.title}>
                    <span className="block truncate">{project.title}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
        )}
      </div>
      <div className="space-y-2 rounded-md border border-border/70 p-3">
        <p className="text-sm font-medium">
          <T>Wake triggers</T>
        </p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <Switch
              checked={draft.wakeMentions}
              disabled={!canOperate}
              onCheckedChange={(checked) => set({ wakeMentions: Boolean(checked) })}
              aria-label={gt`Wake on mentions`}
            />
            <T>Mentions</T>
          </label>
          <label className="flex items-center gap-2">
            <Switch
              checked={draft.wakeDirectMessages}
              disabled={!canOperate}
              onCheckedChange={(checked) => set({ wakeDirectMessages: Boolean(checked) })}
              aria-label={gt`Wake on direct messages`}
            />
            <T>Direct messages</T>
          </label>
          <label className="flex items-center gap-2">
            <Switch
              checked={draft.wakeRoutines}
              disabled={!canOperate}
              onCheckedChange={(checked) => {
                const enabled = Boolean(checked);
                set({
                  wakeRoutines: enabled,
                  ...(enabled
                    ? { allow: applyCapabilityGlobs(draft.allow, MANAGE_ROUTINES_GLOBS, true) }
                    : {}),
                });
              }}
              aria-label={gt`Wake on routines`}
            />
            <T>Routines</T>
          </label>
        </div>
      </div>
      <div className="space-y-2.5 rounded-md border border-border/70 p-3">
        <div className="space-y-0.5">
          <p className="text-sm font-medium">
            <T>Capabilities</T>
          </p>
          <p className="text-xs text-muted-foreground">
            <T>Toggle built-in capabilities to add or remove their allowed tool patterns below.</T>
          </p>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {CAPABILITY_PRESETS.map((preset) => {
            const label = messages(preset.label);
            const checked = hasAllGlobs(draft.allow, preset.globs);
            return (
              <label
                key={preset.id}
                className="flex items-start justify-between gap-3 rounded-md border border-border/50 px-2.5 py-2"
              >
                <span className="min-w-0 space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">{label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {messages(preset.description)}
                  </span>
                </span>
                <Switch
                  checked={checked}
                  disabled={!canOperate}
                  onCheckedChange={(next) =>
                    set({ allow: applyCapabilityGlobs(draft.allow, preset.globs, Boolean(next)) })
                  }
                  aria-label={label}
                />
              </label>
            );
          })}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={gt`Allowed tools`} htmlFor="bot-allow" hint={gt`One per line, * matches any`}>
          <Textarea
            id="bot-allow"
            aria-label={gt`Allowed tools`}
            disabled={!canOperate}
            size="sm"
            // oxlint-disable-next-line t3code/no-untranslated-copy -- tool names, not prose
            placeholder={"Read\nmcp__server__*"}
            value={draft.allow}
            onChange={(event) => set({ allow: event.target.value })}
          />
        </Field>
        <Field label={gt`Denied tools`} htmlFor="bot-deny" hint={gt`One per line, * matches any`}>
          <Textarea
            id="bot-deny"
            aria-label={gt`Denied tools`}
            disabled={!canOperate}
            size="sm"
            placeholder="Bash"
            value={draft.deny}
            onChange={(event) => set({ deny: event.target.value })}
          />
        </Field>
      </div>
      <Field
        label={gt`MCP servers`}
        htmlFor="bot-mcp"
        hint={gt`Servers not listed here are not attached`}
      >
        {configuredMcpNames.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pb-1">
            {configuredMcpNames.map((serverName) => {
              const attached = activeMcpServers.includes(serverName);
              return (
                <button
                  key={serverName}
                  type="button"
                  disabled={!canOperate}
                  onClick={() => toggleMcpServer(serverName)}
                  className="cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Badge variant={attached ? "default" : "outline"}>{serverName}</Badge>
                </button>
              );
            })}
          </div>
        ) : null}
        <Input
          id="bot-mcp"
          aria-label={gt`MCP servers`}
          disabled={!canOperate}
          value={draft.mcpServers}
          onChange={(event) => set({ mcpServers: event.currentTarget.value })}
        />
      </Field>
      <div className="space-y-3 rounded-md border border-border/70 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">
              <T>Gateway</T>
            </p>
            <p className="text-xs text-muted-foreground">
              <T>
                An MCP server the bot reaches as itself, acting for whoever asked. Each turn trades
                the bot's client credentials for a short-lived token in that person's name. Its
                tools still need an allowed-tools entry.
              </T>
            </p>
          </div>
          <Switch
            checked={draft.gateway !== null}
            disabled={!canOperate}
            onCheckedChange={(checked) =>
              set({ gateway: checked ? (initial.gateway ?? EMPTY_GATEWAY) : null })
            }
            aria-label={gt`Use a gateway`}
          />
        </div>
        {draft.gateway !== null ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={gt`Server name`}
              htmlFor="bot-gateway-name"
              hint={gt`Tools are mcp__<name>__*`}
            >
              <Input
                id="bot-gateway-name"
                disabled={!canOperate}
                value={draft.gateway.name}
                onChange={(event) => setGateway({ name: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`MCP URL`} htmlFor="bot-gateway-mcp-url">
              <Input
                id="bot-gateway-mcp-url"
                type="url"
                disabled={!canOperate}
                value={draft.gateway.mcpUrl}
                onChange={(event) => setGateway({ mcpUrl: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Token URL`} htmlFor="bot-gateway-token-url">
              <Input
                id="bot-gateway-token-url"
                type="url"
                disabled={!canOperate}
                value={draft.gateway.tokenUrl}
                onChange={(event) => setGateway({ tokenUrl: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Client ID`} htmlFor="bot-gateway-client-id">
              <Input
                id="bot-gateway-client-id"
                disabled={!canOperate}
                value={draft.gateway.clientId}
                onChange={(event) => setGateway({ clientId: event.currentTarget.value })}
              />
            </Field>
            <Field
              label={gt`Client secret`}
              htmlFor="bot-gateway-client-secret"
              hint={draft.gateway.clientSecretSet ? gt`Set` : gt`Not set`}
            >
              <Input
                id="bot-gateway-client-secret"
                type="password"
                autoComplete="off"
                disabled={!canOperate}
                placeholder={draft.gateway.clientSecretSet ? gt`Leave empty to keep it` : ""}
                value={draft.gateway.clientSecret}
                onChange={(event) => setGateway({ clientSecret: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Subject token type`} htmlFor="bot-gateway-subject-type">
              <Input
                id="bot-gateway-subject-type"
                disabled={!canOperate}
                value={draft.gateway.subjectTokenType}
                onChange={(event) => setGateway({ subjectTokenType: event.currentTarget.value })}
              />
            </Field>
            <Field
              label={gt`Your email at the gateway`}
              htmlFor="bot-gateway-owner-email"
              hint={gt`For messages you send from T3 Code`}
            >
              <Input
                id="bot-gateway-owner-email"
                type="email"
                disabled={!canOperate}
                value={draft.gateway.ownerEmail}
                onChange={(event) => setGateway({ ownerEmail: event.currentTarget.value })}
              />
            </Field>
            <Field
              label={gt`Extra parameters`}
              htmlFor="bot-gateway-params"
              hint={gt`name=value, one per line`}
            >
              <Textarea
                id="bot-gateway-params"
                size="sm"
                disabled={!canOperate}
                value={draft.gateway.extraParams}
                onChange={(event) => setGateway({ extraParams: event.target.value })}
              />
            </Field>
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <Switch
            checked={draft.enabled}
            disabled={!canOperate}
            onCheckedChange={(checked) => set({ enabled: Boolean(checked) })}
            aria-label={gt`Enabled`}
          />
          <T>Enabled</T>
        </div>
        <div className="flex items-center gap-2">
          {savedNote && !showCancel ? (
            <span className="text-xs text-muted-foreground">
              <T>Saved</T>
            </span>
          ) : null}
          {showCancel && onClose ? (
            <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
              <T>Cancel</T>
            </Button>
          ) : null}
          <Button size="sm" disabled={!canSave} onClick={() => void save()}>
            {saveLabel ?? <T>Save</T>}
          </Button>
        </div>
      </div>
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}
    </div>
  );
}
