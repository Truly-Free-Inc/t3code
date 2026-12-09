import { useAtomValue } from "@effect/atom-react";
import { botFailure } from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  Bot,
  BotId,
  BotGatewayInput,
  BotKind,
  BotUpsertInput,
  EnvironmentId,
  ModelSelection,
  ProjectId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { MessageSquareIcon, PencilIcon, PlusIcon, BookOpenIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { botsEnvironment } from "../../state/bots";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { BotSkillsPanel } from "./BotSkillsPanel";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection, SETTINGS_PICKER_TRIGGER_CLASSNAME } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { scheduledTaskDefaultModel } from "./scheduledTasksSettings.logic";

const CLAUDE_DRIVER = "claudeAgent";

const splitLines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
const splitList = (value: string) =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");

interface Draft {
  readonly id: BotId | null;
  readonly name: string;
  readonly kind: BotKind;
  readonly instructions: string;
  readonly modelSelection: ModelSelection | null;
  readonly projectId: string;
  readonly allow: string;
  readonly deny: string;
  readonly mcpServers: string;
  readonly enabled: boolean;
  readonly gateway: GatewayDraft | null;
  /** The bot had a gateway when the editor opened, so turning it off removes it. */
  readonly hadGateway: boolean;
}

interface GatewayDraft {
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

const EMPTY_GATEWAY: GatewayDraft = {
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

const gatewayToDraft = (gateway: NonNullable<Bot["gateway"]>): GatewayDraft => ({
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

const gatewayComplete = (gateway: GatewayDraft) =>
  [
    gateway.name,
    gateway.mcpUrl,
    gateway.tokenUrl,
    gateway.clientId,
    gateway.subjectTokenType,
  ].every((value) => value.trim() !== "") &&
  (gateway.clientSecretSet || gateway.clientSecret !== "");

const gatewayInput = (gateway: GatewayDraft): BotGatewayInput => ({
  name: gateway.name.trim(),
  mcpUrl: gateway.mcpUrl.trim(),
  tokenUrl: gateway.tokenUrl.trim(),
  clientId: gateway.clientId.trim(),
  subjectTokenType: gateway.subjectTokenType.trim(),
  extraParams: parseParams(gateway.extraParams),
  ...(gateway.ownerEmail.trim() === "" ? {} : { ownerEmail: gateway.ownerEmail.trim() }),
  ...(gateway.clientSecret === "" ? {} : { clientSecret: gateway.clientSecret }),
});

const EMPTY_DRAFT: Draft = {
  id: null,
  name: "",
  kind: "personal",
  instructions: "",
  modelSelection: null,
  projectId: "",
  allow: "",
  deny: "",
  mcpServers: "",
  enabled: true,
  gateway: null,
  hadGateway: false,
};

const botToDraft = (bot: Bot): Draft => ({
  id: bot.id,
  name: bot.name,
  kind: bot.kind,
  instructions: bot.instructions,
  modelSelection: bot.modelSelection,
  projectId: bot.projectId,
  allow: bot.toolPolicy.allow.join("\n"),
  deny: bot.toolPolicy.deny.join("\n"),
  mcpServers: bot.toolPolicy.mcpServers.join(", "),
  enabled: bot.enabled,
  gateway: bot.gateway === undefined ? null : gatewayToDraft(bot.gateway),
  hadGateway: bot.gateway !== undefined,
});

/** Bots (Labs) for the selected environment: the list, a message box per bot, and one editor. */
export function BotsSection() {
  const { environment } = useSettingsScope();
  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  if (environmentId === null) return null;
  return <BotsSectionBody key={environmentId} environmentId={environmentId} />;
}

function BotsSectionBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const bots = useEnvironmentQuery(botsEnvironment.list({ environmentId, input: {} }));
  const canOperate = useAtomValue(botsEnvironment.upsert.permissionAtom(environmentId));
  const setEnabled = useAtomCommand(botsEnvironment.setEnabled, {
    label: "set bot enabled",
    reportFailure: false,
  });
  const remove = useAtomCommand(botsEnvironment.delete, {
    label: "delete bot",
    reportFailure: false,
  });
  const message = useAtomCommand(botsEnvironment.message, {
    label: "message bot",
    reportFailure: false,
  });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [messaging, setMessaging] = useState<{ id: BotId; text: string } | null>(null);
  const [skillsOf, setSkillsOf] = useState<BotId | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const report = (result: { readonly _tag: string }) => {
    if (result._tag === "Success") return true;
    const error = squashAtomCommandFailure(result as never);
    setFailure(botFailure(error) ?? gt`The request failed.`);
    return false;
  };

  const toggle = async (bot: Bot, enabled: boolean) => {
    setFailure(null);
    report(await setEnabled({ environmentId, input: { id: bot.id, enabled } }));
  };
  const deleteBot = async (bot: Bot) => {
    const text = `${gt`Delete "${{ name: bot.name }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(text, { variant: "destructive" })) ?? window.confirm(text);
    if (!confirmed) return;
    setFailure(null);
    report(await remove({ environmentId, input: { id: bot.id } }));
  };
  const send = async (target: { id: BotId; text: string }) => {
    const text = target.text.trim();
    if (text === "" || busy) return;
    setFailure(null);
    setBusy(true);
    const result = await message({ environmentId, input: { botId: target.id, text } });
    setBusy(false);
    if (!report(result) || result._tag !== "Success") return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
    });
  };

  const list = bots.data?.bots ?? [];
  return (
    <SettingsSection
      id="bots"
      title={gt`Bots`}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={!canOperate || editing !== null}
          onClick={() => setEditing(EMPTY_DRAFT)}
        >
          <PlusIcon className="size-3.5" />
          <T>New bot</T>
        </Button>
      }
    >
      <SettingsRow
        title={gt`How bots work`}
        description={gt`A bot is a named agent that answers messages as its own thread. It asks the person who asked before any write. Bots run only on Claude models.`}
      />
      {failure ? (
        <p role="alert" className="px-3 py-2 text-sm text-destructive sm:px-4">
          {failure}
        </p>
      ) : null}
      {list.length === 0 && bots.data !== null ? <SettingsRow title={gt`No bots yet`} /> : null}
      {list.map((bot) => (
        <SettingsRow
          key={bot.id}
          title={
            <span className="flex items-center gap-2">
              <span>{bot.name}</span>
              <Badge variant="outline">{bot.kind === "team" ? gt`Team` : gt`Personal`}</Badge>
            </span>
          }
          description={bot.modelSelection.model}
          control={
            <div className="flex items-center gap-1">
              <Switch
                checked={bot.enabled}
                disabled={!canOperate}
                onCheckedChange={(checked) => void toggle(bot, Boolean(checked))}
                aria-label={gt`Enable ${{ name: bot.name }}`}
              />
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Message ${{ name: bot.name }}`}
                disabled={!canOperate}
                onClick={() => setMessaging({ id: bot.id, text: "" })}
              >
                <MessageSquareIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Skills and behaviours for ${{ name: bot.name }}`}
                aria-expanded={skillsOf === bot.id}
                onClick={() => setSkillsOf(skillsOf === bot.id ? null : bot.id)}
              >
                <BookOpenIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Edit ${{ name: bot.name }}`}
                disabled={!canOperate}
                onClick={() => setEditing(botToDraft(bot))}
              >
                <PencilIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Delete ${{ name: bot.name }}`}
                disabled={!canOperate}
                onClick={() => void deleteBot(bot)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
          }
        >
          {messaging?.id === bot.id ? (
            <div className="mt-2 flex items-center gap-2">
              <Input
                aria-label={gt`Message to ${{ name: bot.name }}`}
                value={messaging.text}
                onChange={(event) => setMessaging({ id: bot.id, text: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void send(messaging);
                }}
              />
              <Button
                size="xs"
                disabled={busy || messaging.text.trim() === ""}
                onClick={() => void send(messaging)}
              >
                <T>Send</T>
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setMessaging(null)}>
                <T>Cancel</T>
              </Button>
            </div>
          ) : null}
          {skillsOf === bot.id ? (
            <BotSkillsPanel environmentId={environmentId} botId={bot.id} canOperate={canOperate} />
          ) : null}
        </SettingsRow>
      ))}
      {editing ? (
        <BotEditor
          // A new draft per bot keeps the form's state from leaking between edits.
          key={editing.id ?? "new"}
          environmentId={environmentId}
          initial={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: ReactNode;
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

function BotEditor({
  environmentId,
  initial,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initial: Draft;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const upsert = useAtomCommand(botsEnvironment.upsert, {
    label: "save bot",
    reportFailure: false,
  });
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const allProjects = useProjects();
  const projects = allProjects.filter(
    (project) =>
      project.environmentId === environmentId &&
      (project.archivedAt == null || project.id === initial.projectId),
  );
  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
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
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const canSave =
    !saving &&
    draft.name.trim() !== "" &&
    selection !== null &&
    selectedProjectId !== "" &&
    draft.instructions.length <= 20_000 &&
    (draft.gateway === null || gatewayComplete(draft.gateway));
  const setGateway = (patch: Partial<GatewayDraft>) =>
    setDraft((current) => ({
      ...current,
      gateway: { ...(current.gateway ?? EMPTY_GATEWAY), ...patch },
    }));

  const save = async () => {
    if (!canSave || selection === null) return;
    setFailure(null);
    setSaving(true);
    const input: BotUpsertInput = {
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name.trim(),
      kind: draft.kind,
      instructions: draft.instructions,
      modelSelection: selection,
      runtimeMode: "approval-required",
      projectId: selectedProjectId as ProjectId,
      workspaceStrategy: { type: "root" },
      toolPolicy: {
        mcpServers: splitList(draft.mcpServers),
        allow: splitLines(draft.allow),
        deny: splitLines(draft.deny),
      },
      wake: { mentions: true, directMessages: true, routines: false },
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
      onClose();
      return;
    }
    setFailure(botFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
  };

  return (
    <div className="space-y-3 px-3 py-3 sm:px-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={gt`Name`} htmlFor="bot-name">
          <Input
            id="bot-name"
            value={draft.name}
            onChange={(event) => set({ name: event.currentTarget.value })}
          />
        </Field>
        <Field label={gt`Kind`} htmlFor="bot-kind">
          <Select value={draft.kind} onValueChange={(kind) => kind && set({ kind })}>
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
          className="max-h-64 overflow-y-auto"
          value={draft.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={gt`Model`} htmlFor="bot-model">
          <ProviderModelPicker
            environmentId={environmentId}
            disabled={saving}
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
        <Field label={gt`Project`} htmlFor="bot-project">
          <Select value={selectedProjectId} onValueChange={(id) => set({ projectId: id ?? "" })}>
            <SelectTrigger size="sm" id="bot-project">
              <SelectValue placeholder={gt`Select a project`}>{selectedProject?.title}</SelectValue>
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
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={gt`Allowed tools`} htmlFor="bot-allow" hint={gt`One per line, * matches any`}>
          <Textarea
            id="bot-allow"
            aria-label={gt`Allowed tools`}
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
        <Input
          id="bot-mcp"
          aria-label={gt`MCP servers`}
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
                value={draft.gateway.name}
                onChange={(event) => setGateway({ name: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`MCP URL`} htmlFor="bot-gateway-mcp-url">
              <Input
                id="bot-gateway-mcp-url"
                type="url"
                value={draft.gateway.mcpUrl}
                onChange={(event) => setGateway({ mcpUrl: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Token URL`} htmlFor="bot-gateway-token-url">
              <Input
                id="bot-gateway-token-url"
                type="url"
                value={draft.gateway.tokenUrl}
                onChange={(event) => setGateway({ tokenUrl: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Client ID`} htmlFor="bot-gateway-client-id">
              <Input
                id="bot-gateway-client-id"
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
                placeholder={draft.gateway.clientSecretSet ? gt`Leave empty to keep it` : ""}
                value={draft.gateway.clientSecret}
                onChange={(event) => setGateway({ clientSecret: event.currentTarget.value })}
              />
            </Field>
            <Field label={gt`Subject token type`} htmlFor="bot-gateway-subject-type">
              <Input
                id="bot-gateway-subject-type"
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
            onCheckedChange={(checked) => set({ enabled: Boolean(checked) })}
            aria-label={gt`Enabled`}
          />
          <T>Enabled</T>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm" disabled={!canSave} onClick={() => void save()}>
            <T>Save</T>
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
