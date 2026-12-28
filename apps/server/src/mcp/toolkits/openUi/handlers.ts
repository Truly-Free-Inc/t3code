import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import * as Operations from "../../../openUi/OpenUiOperations.ts";
import { OpenUiCatalogService } from "../../../openUi/OpenUiCatalogService.ts";
import { OpenUiError } from "../../../openUi/OpenUiTypes.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { OpenUiToolkit } from "./tools.ts";

// A first call waits for the download it starts (20 s) and then reads guides.
const READ_TIMEOUT = Duration.seconds(60);
const REFRESH_TIMEOUT = Duration.seconds(45);

/** Open UI tools are served only while Labs has them on, and only when the service is built in. */
const withService = <A, E, R>(
  run: Effect.Effect<A, E, R | OpenUiCatalogService>,
): Effect.Effect<
  A,
  E | OpenUiError,
  Exclude<R, OpenUiCatalogService> | McpInvocationContext.McpInvocationContext
> =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (scope.openUi !== true) {
      return yield* new OpenUiError({
        reason: "off",
        message:
          "The Open UI design reference is off. The user turns it on in Settings, Labs, Open UI design reference.",
      });
    }
    const service = yield* Effect.serviceOption(OpenUiCatalogService);
    if (service._tag === "None") {
      return yield* new OpenUiError({
        reason: "unavailable",
        message: "The Open UI design reference is not available in this server build.",
      });
    }
    return yield* run.pipe(Effect.provideService(OpenUiCatalogService, service.value));
  }) as Effect.Effect<
    A,
    E | OpenUiError,
    Exclude<R, OpenUiCatalogService> | McpInvocationContext.McpInvocationContext
  >;

export const layer = McpToolAccess.toLayer(OpenUiToolkit, {
  openui_find_patterns: McpToolAccess.audited(
    McpToolAccess.readsAsCaller((input) => withService(Operations.findPatterns(input))),
    READ_TIMEOUT,
  ),
  openui_search_interactions: McpToolAccess.audited(
    McpToolAccess.readsAsCaller((input) => withService(Operations.searchInteractions(input))),
    READ_TIMEOUT,
  ),
  openui_get_guide: McpToolAccess.audited(
    McpToolAccess.readsAsCaller((input) => withService(Operations.getGuide(input))),
    READ_TIMEOUT,
  ),
  openui_get_media: McpToolAccess.audited(
    McpToolAccess.readsAsCaller(({ code }) => withService(Operations.getMedia(code))),
    READ_TIMEOUT,
  ),
  openui_list_apps: McpToolAccess.audited(
    McpToolAccess.readsAsCaller((input) => withService(Operations.listApps(input))),
    READ_TIMEOUT,
  ),
  openui_list_tags: McpToolAccess.audited(
    McpToolAccess.readsAsCaller((input) => withService(Operations.listTagsOrCategories(input))),
    READ_TIMEOUT,
  ),
  openui_refresh_catalog: McpToolAccess.audited(
    McpToolAccess.readsAsCaller(({ statusOnly }) =>
      withService(Operations.refreshCatalog(statusOnly)),
    ),
    REFRESH_TIMEOUT,
  ),
});
