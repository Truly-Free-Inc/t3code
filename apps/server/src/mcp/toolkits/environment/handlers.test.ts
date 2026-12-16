import { expect, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type Project,
  ProjectId,
  ProviderInstanceId,
  SecretRef,
  type ServerSettingsPatch,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as Projects from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpCallBudget from "../../McpCallBudget.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");
const projectId = ProjectId.make("project:preferences");

const layerEnvironment = (overrides: {
  readonly getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"];
  readonly updateSettings?: Settings.ServerSettingsService["Service"]["updateSettings"];
  readonly updateProjectMcpServer?: Settings.ServerSettingsService["Service"]["updateProjectMcpServer"];
  readonly consumeSecret?: SecretRequests.SecretRequests["Service"]["consume"];
  readonly settings?: typeof DEFAULT_SERVER_SETTINGS;
}) =>
  Layer.mergeAll(
    ThreadCommandExecutor.layer,
    Layer.mock(McpSignIn.McpSignIn)({
      // Saves as settings would; sign-in cleanup is McpSignIn's own concern, tested there.
      saveServer: ({ name, config }) =>
        overrides.updateSettings === undefined
          ? Effect.die("updateSettings not mocked")
          : overrides.updateSettings({ mcpServers: { [name]: config } }),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "provider:preferences",
      thread: {
        threadId,
        providerSessionId: "provider:preferences",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: overrides.getThreadShell,
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Test",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      }),
    }),
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.succeed(overrides.settings ?? DEFAULT_SERVER_SETTINGS),
      ...(overrides.updateSettings === undefined
        ? {}
        : { updateSettings: overrides.updateSettings }),
      ...(overrides.updateProjectMcpServer === undefined
        ? {}
        : { updateProjectMcpServer: overrides.updateProjectMcpServer }),
    }),
    Layer.mock(Projects.ProjectService)({
      getById: (id) =>
        id === projectId
          ? Effect.succeedSome({ id: projectId } as unknown as Project)
          : Effect.succeedNone,
    }),
    Layer.mock(SecretRequests.SecretRequests)(
      overrides.consumeSecret === undefined ? {} : { consume: overrides.consumeSecret },
    ),
    Layer.mock(HostResources.HostResources)({
      read: Effect.succeed({
        sampledAt: 0,
        cpuUtilization: 0.934,
        cpuCount: 16,
        availableMemoryBytes: 3.26e9,
        totalMemoryBytes: 64e9,
        diskFreeBytes: 812e9,
        diskTotalBytes: 2e12,
      }),
      readPressure: Effect.succeed({ ...CALM_HOST_PRESSURE, memory: "severe", cpu: "elevated" }),
    }),
  );

it.effect("t3_mcp_server_update saves a secretRef as a secret and never shows it back", () => {
  const ref = SecretRef.make("secret-ref:linear");
  const clientRef = SecretRef.make("secret-ref:linear-client");
  let saved: ServerSettingsPatch | undefined;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: { secretRef: ref, prefix: "Bearer " },
            "X-Team": "${LINEAR_TEAM}",
          },
          oauth: { clientId: "lin-client", clientSecret: { secretRef: clientRef } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(saved?.mcpServers?.linear?.transport).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [
        { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
        { name: "X-Team", value: "${LINEAR_TEAM}", sensitive: false },
      ],
      oauth: { clientId: "lin-client", clientSecret: { value: "client-secret", sensitive: true } },
    });
    expect(result.at(-1)?.result).toEqual({
      revisions: expect.any(Object),
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true }, "X-Team": "${LINEAR_TEAM}" },
          oauth: { clientId: "lin-client", clientSecret: { stored: true } },
        },
      },
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            consumeSecret: (input) =>
              input.ref === ref
                ? Effect.succeed("lin-secret")
                : input.ref === clientRef
                  ? Effect.succeed("client-secret")
                  : Effect.die("unexpected secretRef"),
            updateSettings: (patch) =>
              Effect.sync(() => {
                saved = patch;
                return {
                  ...DEFAULT_SERVER_SETTINGS,
                  mcpServers: { linear: patch.mcpServers!.linear! },
                };
              }),
          }),
        ),
      ),
    ),
  );
});

it.effect("t3_mcp_server_update refuses to keep a secret across a change of transport", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: { command: "linear-mcp", env: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: {
                    type: "http",
                    url: "https://mcp.linear.app/mcp",
                    headers: [
                      { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
                    ],
                  },
                },
              },
            },
            updateSettings: () => Effect.die("must not save"),
          }),
        ),
      ),
    ),
  ),
);

it.effect("t3_mcp_server_update with projectId switches the environment's server there", () => {
  const linear = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  let saved: unknown;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", { projectId, name: "docs", server: { enabled: false } })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(saved).toEqual([projectId, "docs", { enabled: false }]);
    expect(result.at(-1)?.result).toEqual({
      revisions: expect.any(Object),
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true } },
        },
        docs: { enabled: false },
      },
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              mcpServers: {
                docs: {
                  enabled: true,
                  transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
                },
              },
              projectSettingsOverrides: {
                [projectId]: { defaultAutoPull: false, mcpServers: { linear } },
              },
            },
            updateProjectMcpServer: (id, name, server) =>
              Effect.sync(() => {
                saved = [id, name, server];
                return {
                  ...DEFAULT_SERVER_SETTINGS,
                  projectSettingsOverrides: {
                    [id]: { mcpServers: { linear, [name]: server! } },
                  },
                };
              }),
          }),
        ),
      ),
    ),
  );
});

it("preferences cuts writing-style instructions at a whole grapheme", () => {
  const view = (customInstructions: string) =>
    EnvironmentHandlers.preferences({
      ...DEFAULT_SERVER_SETTINGS,
      sourceControlWritingStyle: {
        ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
        customInstructions,
      },
    }).sourceControlWritingStyle;

  expect(view(`${"a".repeat(3999)}🇺🇸`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
  expect(view(`${"a".repeat(3999)}ကါ`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
});

it.effect("every config call leaves one audit log line without its arguments", () => {
  const lines: Array<{ message: unknown; annotations: Record<string, unknown> }> = [];
  const logger = Logger.make(({ message, fiber }) => {
    lines.push({ message, annotations: { ...fiber.getRef(References.CurrentLogAnnotations) } });
  });
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    yield* toolkit
      .handle("t3_environment_preferences_update", {
        sourceControlWritingStyle: {
          ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
          customInstructions: "private-instructions",
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    yield* toolkit
      .handle("t3_mcp_server_update", { name: "docs", server: { url: "https://x", command: "y" } })
      .pipe(Stream.unwrap, Stream.runCollect);
    yield* toolkit.handle("t3_environment_read", {}).pipe(Stream.unwrap, Stream.runCollect);

    const audits = lines.filter(({ message }) => JSON.stringify(message).includes("audited call"));
    expect(audits.map(({ annotations }) => annotations)).toEqual([
      expect.objectContaining({
        "mcp.tool": "t3_environment_preferences_update",
        "mcp.caller": "thread",
        "mcp.environmentId": environmentId,
        "mcp.threadId": threadId,
        "mcp.outcome": "ok",
      }),
      expect.objectContaining({
        "mcp.tool": "t3_mcp_server_update",
        "mcp.outcome": "error",
        "mcp.errorCode": "invalid_request",
      }),
      expect.objectContaining({ "mcp.tool": "t3_environment_read", "mcp.outcome": "ok" }),
    ]);
    expect(typeof audits[0]?.annotations["mcp.durationMs"]).toBe("number");
    expect(JSON.stringify(audits)).not.toContain("private-instructions");
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        ),
        Layer.merge(Logger.layer([logger], { mergeWithExisting: false })),
      ),
    ),
  );
});

it.effect("a caller over its call budget is refused and told when to retry", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const read = toolkit.handle("t3_environment_read", {}).pipe(Stream.unwrap, Stream.runCollect);
    expect((yield* read).at(-1)?.isFailure).toBe(false);
    expect((yield* read).at(-1)?.isFailure).toBe(false);
    expect((yield* read).at(-1)?.result).toMatchObject({
      code: "rate_limited",
      message: expect.stringContaining("Wait a minute"),
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({ getThreadShell: () => Effect.succeed(liveThreadShell(threadId)) }),
        ),
        Layer.merge(Layer.succeed(McpCallBudget.McpCallBudget, McpCallBudget.makeCallBudget(2))),
      ),
    ),
  ),
);

it.effect("a config write that hangs is stopped and says to read before retrying", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const call = yield* toolkit
      .handle("t3_environment_preferences_update", { enableProviderUpdateChecks: false })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.forkChild);
    yield* TestClock.adjust("2 minutes");
    const result = yield* Fiber.join(call);
    expect(result.at(-1)?.result).toMatchObject({
      code: "timed_out",
      message: expect.stringContaining("Read the current state"),
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            updateSettings: () => Effect.never,
          }),
        ),
      ),
    ),
  ),
);

it.effect("a stale expectedRevision saves nothing and returns the current revision", () => {
  let saves = 0;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const read = yield* toolkit
      .handle("t3_environment_read", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    const { revision } = (read.at(-1)!.result as { preferences: { revision: string } }).preferences;
    const stale = yield* toolkit
      .handle("t3_environment_preferences_update", {
        enableProviderUpdateChecks: false,
        expectedRevision: "00000000",
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(stale.at(-1)?.result).toMatchObject({
      code: "revision_conflict",
      message: expect.stringContaining(`expectedRevision ${revision}`),
    });
    expect(saves).toBe(0);
    const fresh = yield* toolkit
      .handle("t3_environment_preferences_update", {
        enableProviderUpdateChecks: false,
        expectedRevision: revision,
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(fresh.at(-1)?.isFailure).toBe(false);
    expect(saves).toBe(1);

    const staleServer = yield* toolkit
      .handle("t3_mcp_server_update", { name: "linear", server: null, expectedRevision: "x" })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(staleServer.at(-1)?.result).toMatchObject({ code: "revision_conflict" });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            updateSettings: () =>
              Effect.sync(() => (saves += 1)).pipe(Effect.as(DEFAULT_SERVER_SETTINGS)),
          }),
        ),
      ),
    ),
  );
});

it.effect("an MCP server url must be http(s), with ${VAR} parts left to expand later", () => {
  const saved: Array<string> = [];
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const save = (url: string) =>
      toolkit
        .handle("t3_mcp_server_update", { name: "docs", server: { url } })
        .pipe(Stream.unwrap, Stream.runCollect);
    for (const url of ["docs.example/mcp", "ftp://docs.example/mcp", "https://exa mple.com"]) {
      expect((yield* save(url)).at(-1)?.result, url).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("http"),
      });
    }
    for (const url of ["https://${DOCS_HOST}/mcp", "${DOCS_URL}", "http://localhost:3845/mcp"]) {
      expect((yield* save(url)).at(-1)?.isFailure, url).toBe(false);
    }
    expect(saved).toHaveLength(3);
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            updateSettings: (patch) =>
              Effect.sync(() => saved.push(JSON.stringify(patch))).pipe(
                Effect.as(DEFAULT_SERVER_SETTINGS),
              ),
          }),
        ),
      ),
    ),
  );
});

it.effect("a config refusal names the tool that shows what exists", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const missingProject = yield* toolkit
      .handle("t3_mcp_servers_read", { projectId: ProjectId.make("project:missing") })
      .pipe(Stream.unwrap, Stream.runCollect);
    const missingServer = yield* toolkit
      .handle("t3_mcp_server_update", { projectId, name: "nope", server: { enabled: false } })
      .pipe(Stream.unwrap, Stream.runCollect);
    const missingSecret = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "docs",
        server: { url: "https://docs.example/mcp", headers: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(missingProject.at(-1)?.result).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("t3_project_list"),
    });
    expect(missingServer.at(-1)?.result).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("t3_mcp_servers_read"),
    });
    expect(missingSecret.at(-1)?.result).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("request_secret"),
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            updateSettings: () => Effect.die("must not save"),
            updateProjectMcpServer: () => Effect.die("must not save"),
          }),
        ),
      ),
    ),
  ),
);
