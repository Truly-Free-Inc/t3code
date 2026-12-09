import {
  BotError,
  BotId,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type Bot,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { BotsSection } from "./BotsSettings";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const instanceId = ProviderInstanceId.make("claudeAgent");

const bot: Bot = {
  id: BotId.make("helper"),
  name: "Helper",
  kind: "team",
  owner: "me",
  instructions: "Help the team.",
  rulesRev: 1,
  modelSelection: { instanceId, model: "claude-sonnet-5" },
  runtimeMode: "approval-required",
  projectId,
  workspaceStrategy: { type: "root" },
  toolPolicy: { mcpServers: ["trusphere"], allow: ["Read"], deny: [] },
  wake: { mentions: true, directMessages: true, routines: false },
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [
      {
        slug: "claude-sonnet-5",
        name: "Sonnet 5",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ],
    skills: [],
    slashCommands: [],
  },
];

const state = vi.hoisted(() => ({
  bots: [] as Bot[],
  upsert: vi.fn(),
  setEnabled: vi.fn(),
  remove: vi.fn(),
  message: vi.fn(),
  navigate: vi.fn(),
  confirm: vi.fn(),
}));
const allowed = Atom.make(true);

vi.mock("../../state/bots", () => ({
  botsEnvironment: {
    list: () => "list",
    upsert: { run: state.upsert, permissionAtom: () => allowed },
    setEnabled: { run: state.setEnabled, permissionAtom: () => allowed },
    delete: { run: state.remove, permissionAtom: () => allowed },
    message: { run: state.message, permissionAtom: () => allowed },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { bots: state.bots },
    error: null,
    isPending: false,
    refresh: () => {},
  }),
}));
// Each command's `run` stands in for the command the component runs.
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));
vi.mock(import("../../state/server"), async (original) => ({
  ...(await original()),
  serverEnvironment: {
    ...(await original()).serverEnvironment,
    providersValueAtom: (() => Atom.make(providers)) as never,
  },
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: projectId, environmentId, title: "Project" }]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    environment: { environmentId, connection: { phase: "connected" } },
  })) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
vi.mock(import("../../confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: (async (message: string) => state.confirm(message)) as never,
}));

const success = (value: unknown) => ({ _tag: "Success", value });

function setup() {
  state.bots = [bot];
  state.upsert.mockReset().mockResolvedValue(success({ bot }));
  state.setEnabled.mockReset().mockResolvedValue(success({ bot }));
  state.remove.mockReset().mockResolvedValue(success({ id: bot.id }));
  state.message.mockReset();
  state.navigate.mockReset();
  state.confirm.mockReset().mockReturnValue(true);
}

describe("BotsSection", () => {
  it("lists bots and toggles one off", async () => {
    setup();
    await using _ = await render(<BotsSection />);
    await expect.element(page.getByText("Helper", { exact: true })).toBeVisible();
    await expect.element(page.getByText("claude-sonnet-5")).toBeVisible();
    await userEvent.click(page.getByRole("switch", { name: "Enable Helper" }));
    expect(state.setEnabled).toHaveBeenCalledWith({
      environmentId,
      input: { id: bot.id, enabled: false },
    });
  });

  it("creates a bot with fixed defaults and one glob per line", async () => {
    setup();
    await using _ = await render(<BotsSection />);
    await userEvent.click(page.getByRole("button", { name: "New bot" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Scribe");
    await userEvent.fill(page.getByRole("textbox", { name: "Instructions" }), "Write things down.");
    await userEvent.fill(
      page.getByRole("textbox", { name: "Allowed tools" }),
      "Read\nmcp__trusphere__*",
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Denied tools" }), "Bash");
    await userEvent.fill(page.getByRole("textbox", { name: "MCP servers" }), "trusphere, github");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(state.upsert).toHaveBeenCalledWith({
      environmentId,
      input: {
        name: "Scribe",
        kind: "personal",
        instructions: "Write things down.",
        modelSelection: { instanceId, model: "claude-sonnet-5" },
        runtimeMode: "approval-required",
        projectId,
        workspaceStrategy: { type: "root" },
        toolPolicy: {
          mcpServers: ["trusphere", "github"],
          allow: ["Read", "mcp__trusphere__*"],
          deny: ["Bash"],
        },
        wake: { mentions: true, directMessages: true, routines: false },
        enabled: true,
      },
    });
  });

  it("deletes only after confirmation", async () => {
    setup();
    state.confirm.mockReturnValue(false);
    await using _ = await render(
      <>
        <BotsSection />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Delete Helper" }));
    expect(state.remove).not.toHaveBeenCalled();
    state.confirm.mockReturnValue(true);
    await userEvent.click(page.getByRole("button", { name: "Delete Helper" }));
    expect(state.remove).toHaveBeenCalledWith({ environmentId, input: { id: bot.id } });
  });

  it("messages a bot and opens its thread, or shows the server's reason", async () => {
    setup();
    state.message
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail(
          new BotError({ reason: "bot-disabled", message: "Helper is turned off." }),
        ),
      })
      .mockResolvedValueOnce(
        success({ threadId: ThreadId.make("bot-thread"), conversationKey: "c1" }),
      );
    await using _ = await render(<BotsSection />);
    await userEvent.click(page.getByRole("button", { name: "Message Helper" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Message to Helper" }), "Hello");
    await userEvent.click(page.getByRole("button", { name: "Send" }));
    expect(state.message).toHaveBeenLastCalledWith({
      environmentId,
      input: { botId: bot.id, text: "Hello" },
    });
    await expect.element(page.getByText("Helper is turned off.")).toBeVisible();
    expect(state.navigate).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Send" }));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: "bot-thread" },
    });
  });
});
