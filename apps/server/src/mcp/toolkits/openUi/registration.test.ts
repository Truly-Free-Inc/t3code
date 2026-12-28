import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { OpenUiCatalogService, type OpenUiStatus } from "../../../openUi/OpenUiCatalogService.ts";
import { fixtureCatalog, guideMarkdown } from "../../../openUi/OpenUiFixtures.testkit.ts";
import * as Operations from "../../../openUi/OpenUiOperations.ts";
import { OpenUiError } from "../../../openUi/OpenUiTypes.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const scope = (openUi: boolean): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-open-ui-test"),
  requestNamespace: "provider-session-open-ui-test",
  thread: {
    threadId: ThreadId.make("thread-open-ui-test"),
    providerSessionId: "provider-session-open-ui-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
  openUi,
});
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const catalog = fixtureCatalog();
const status: OpenUiStatus = { catalog, guidesCached: 2, refreshing: false };
const refreshes: Array<string> = [];

const layerService = Layer.succeed(OpenUiCatalogService, {
  status: Effect.succeed(status),
  catalog: Effect.succeed(catalog),
  refresh: () => Effect.sync(() => void refreshes.push("refresh")).pipe(Effect.as(catalog)),
  guide: (path) =>
    path.includes("9999999999")
      ? Effect.fail(new OpenUiError({ reason: "offline", message: "offline" }))
      : Effect.succeed(guideMarkdown(path.split("/")[2] ?? "0000000000")),
});

const layerWith = (service: Layer.Layer<never> | Layer.Layer<OpenUiCatalogService>) =>
  McpHttpServer.layerOpenUiToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provideMerge(service),
  );

const call = (name: string, args: Record<string, unknown>, openUi = true) =>
  Effect.flatMap(McpServer.McpServer, (server) => server.callTool({ name, arguments: args })).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope(openUi)),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const textOf = (result: McpSchema.CallToolResult) =>
  result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");

describe("open ui tools through the MCP server", () => {
  it.layer(layerWith(layerService))((it) => {
    it.effect("registers all seven and serves compact text with an output schema", () =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        expect(server.tools.map(({ tool }) => tool.name).toSorted()).toEqual([
          "openui_find_patterns",
          "openui_get_guide",
          "openui_get_media",
          "openui_list_apps",
          "openui_list_tags",
          "openui_refresh_catalog",
          "openui_search_interactions",
        ]);
        for (const { tool } of server.tools) {
          expect(tool.outputSchema, tool.name).toMatchObject({
            type: "object",
            properties: { text: {}, truncated: {} },
          });
        }

        const found = yield* call("openui_find_patterns", { task: "bottom sheet that expands" });
        expect(found.isError).toBe(false);
        const text = (found.structuredContent as { text: string }).text;
        expect(text).toContain("closest match: 1000000001 · Orbit Plan Sheet Expand");
        expect(text).toContain(
          "Check: Keep the sheet anchored to the bottom edge while it settles.",
        );
        expect(text).toContain(
          `https://github.com/21ar/open-ui/blob/${catalog.revision}/guides/references/1000000001/DESIGN.md`,
        );
        // CALL-04: the same result as JSON text for clients that ignore structuredContent.
        expect(JSON.parse(textOf(found))).toEqual(found.structuredContent);
      }),
    );

    it.effect("searches, pages and filters", () =>
      Effect.gen(function* () {
        const page = yield* call("openui_search_interactions", {
          tags: ["Drag"],
          limit: 1,
        });
        const first = page.structuredContent as { text: string; truncated: boolean; next?: string };
        expect(first.truncated).toBe(true);
        expect(first.next).toContain("offset 1");
        expect(first.text).toContain("2 matches, showing 1-1.");

        const none = yield* call("openui_search_interactions", { query: "zeppelin" });
        expect((none.structuredContent as { text: string }).text).toContain("openui_list_tags");

        const tags = yield* call("openui_list_tags", { group: "Patterns", query: "sheet" });
        expect((tags.structuredContent as { text: string }).text).toBe("Patterns: Bottom Sheet 2");
        const categories = yield* call("openui_list_tags", { of: "categories" });
        expect((categories.structuredContent as { text: string }).text).toContain("Finance");

        const apps = yield* call("openui_list_apps", { query: "air" });
        expect((apps.structuredContent as { text: string }).text).toContain("Air India");
      }),
    );

    it.effect("gets guides and media links", () =>
      Effect.gen(function* () {
        const guide = yield* call("openui_get_guide", { code: "1000000001" });
        const body = (guide.structuredContent as { text: string }).text;
        expect(body).toContain("## Implementation checks");
        expect(body).not.toContain("Video observations");
        expect(body).toContain("Guide page: https://github.com/21ar/open-ui/blob/");

        const byApp = yield* call("openui_get_guide", { app: "orbit", detail: "full" });
        expect((byApp.structuredContent as { text: string }).text).toContain("Video observations");

        const media = yield* call("openui_get_media", { code: "1000000001" });
        const links = (media.structuredContent as { text: string }).text;
        expect(links).toContain(
          "watch (plays in a browser): https://github.com/21ar/open-ui/blob/",
        );
        expect(links).toContain("download (mp4): https://raw.githubusercontent.com/21ar/open-ui/");
        expect(links).toContain("1080x1920, 6.5 s");
        expect(links).toContain("Screenshot (first frame): https://raw.githubusercontent.com/");
      }),
    );

    it.effect("answers bad input with an isError result that says what to do next", () =>
      Effect.gen(function* () {
        const neither = yield* call("openui_get_guide", {});
        expect(neither.isError).toBe(true);
        expect(textOf(neither)).toContain("Give exactly one of code or app");

        const unknownCode = yield* call("openui_get_media", { code: "9999999999" });
        expect(unknownCode.isError).toBe(true);
        expect(textOf(unknownCode)).toContain("openui_search_interactions");

        const unknownApp = yield* call("openui_get_guide", { app: "Nonesuch" });
        expect(unknownApp.isError).toBe(true);
        expect(textOf(unknownApp)).toContain("openui_list_apps");
      }),
    );

    it.effect("refreshes only when asked, and reports status without any download", () =>
      Effect.gen(function* () {
        refreshes.length = 0;
        const checked = yield* call("openui_refresh_catalog", { statusOnly: true });
        expect(refreshes).toEqual([]);
        const text = (checked.structuredContent as { text: string }).text;
        expect(text).toContain("4 shots, 1 app sites, 1 motion pieces, 3 apps. 2 guides cached.");
        const refreshed = yield* call("openui_refresh_catalog", {});
        expect(refreshes).toEqual(["refresh"]);
        expect((refreshed.structuredContent as { text: string }).text).toContain("Refreshed.");
      }),
    );

    it.effect("hides every tool while the Labs flag is off", () =>
      Effect.gen(function* () {
        for (const name of ["openui_find_patterns", "openui_refresh_catalog"]) {
          const off = yield* call(name, { task: "a sheet" }, false).pipe(Effect.flip);
          expect(off.message).toContain("not found");
        }
      }),
    );
  });

  it.effect("keeps the index description when a guide cannot be fetched", () =>
    Effect.gen(function* () {
      const output = yield* Operations.findPatterns({ task: "bottom sheet expand" }).pipe(
        Effect.provideService(OpenUiCatalogService, {
          ...Context.get(yield* Layer.build(layerService), OpenUiCatalogService),
          guide: () => Effect.fail(new OpenUiError({ reason: "offline", message: "offline" })),
        }),
      );
      expect(output.text).toContain("Behavior: Dragging the handle lifts the sheet; releasing");
      expect(output.text).not.toContain("Check:");
    }).pipe(Effect.scoped),
  );

  it.layer(layerWith(Layer.empty))((it) => {
    it.effect("says so when the server build has no catalog service", () =>
      Effect.gen(function* () {
        const result = yield* call("openui_list_apps", {});
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain("not available in this server build");
      }),
    );
  });
});
