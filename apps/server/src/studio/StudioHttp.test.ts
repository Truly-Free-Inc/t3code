import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { studioApp } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter } from "effect/http";

import { StudioBundles } from "./StudioBundles.ts";
import { layerStudioAppRoute, layerStudioRelayRoute } from "./StudioHttp.ts";
import { STUDIO_RELAY_PATH } from "./studioRelay.ts";

const APP = studioApp("photocraft");
const BASE = `https://hub.test/api/studio/apps/${APP.id}/${APP.version}`;

/** Serves the routes over a temp build directory standing in for an installed version. */
const serveBuild = Effect.fn("test.serveStudioBuild")(function* (
  files: Readonly<Record<string, string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const buildDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-studio-http-test-" });
  for (const [name, content] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(buildDir, name)), { recursive: true });
    yield* fs.writeFileString(path.join(buildDir, name), content);
  }
  const bundles = StudioBundles.of({
    install: () => Effect.void,
    isInstalled: () => Effect.succeed(true),
    prepare: () => Effect.die("unused"),
    enabled: Effect.succeed(true),
    resolveFile: ({ appId, version, relativePath }) =>
      Effect.succeed(
        appId === APP.id && version === APP.version && relativePath in files
          ? path.join(buildDir, relativePath)
          : undefined,
      ),
  });
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        Layer.mergeAll(layerStudioRelayRoute, layerStudioAppRoute).pipe(
          Layer.provideMerge(Layer.succeed(StudioBundles, bundles)),
          Layer.provideMerge(NodeHttpPlatform.layer),
          Layer.provideMerge(NodeServices.layer),
        ),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(() => dispose()),
  );
  return (url: string) => Effect.promise(() => handler(new Request(url)));
});

const indexHtml = `<html><body><canvas id="${APP.id}_canvas"></canvas><script type="module" src="app.js"></script></body></html>`;

it.layer(NodeServices.layer)("Studio HTTP routes", (it) => {
  it.effect("serves the index page sandboxed, with the relay installed", () =>
    Effect.gen(function* () {
      const get = yield* serveBuild({ "index.html": indexHtml });

      for (const url of [`${BASE}/`, `${BASE}/index.html`]) {
        const response = yield* get(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-security-policy")).toBe(
          "sandbox allow-scripts allow-downloads allow-popups allow-forms",
        );
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("cache-control")).toBe("no-cache");
        expect(yield* Effect.promise(() => response.text())).toBe(
          `<html><body><canvas id="${APP.id}_canvas" data-host="page"></canvas>` +
            `<script type="module" src="app.js"></script>` +
            `<script src="${STUDIO_RELAY_PATH}" data-app="${APP.id}"></script></body></html>`,
        );
      }
    }),
  );

  it.effect("sandboxes every HTML file, not only the index", () =>
    Effect.gen(function* () {
      const get = yield* serveBuild({ "docs/help.html": "<p>help</p>" });

      const response = yield* get(`${BASE}/docs/help.html`);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toMatch(/^sandbox /);
      expect(yield* Effect.promise(() => response.text())).toBe("<p>help</p>");
    }),
  );

  it.effect("serves assets as immutable with a wasm type", () =>
    Effect.gen(function* () {
      const get = yield* serveBuild({ "assets/app.wasm": "wasm" });

      const response = yield* get(`${BASE}/assets/app.wasm`);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/wasm");
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }),
  );

  it.effect.each([
    { name: "an unknown app", path: `/api/studio/apps/nope/${APP.version}/index.html` },
    { name: "another version", path: `/api/studio/apps/${APP.id}/0.0.1/index.html` },
    { name: "a file the build lacks", path: `/api/studio/apps/${APP.id}/${APP.version}/x.js` },
  ])("answers 404 for $name", (testCase) =>
    Effect.gen(function* () {
      const get = yield* serveBuild({ "index.html": indexHtml });

      const response = yield* get(`https://hub.test${testCase.path}`);

      expect(response.status).toBe(404);
    }),
  );

  it.effect("answers 404 for an index page without the app's canvas", () =>
    Effect.gen(function* () {
      const get = yield* serveBuild({ "index.html": "<html><body></body></html>" });

      expect((yield* get(`${BASE}/index.html`)).status).toBe(404);
    }),
  );

  it.effect("serves the relay script", () =>
    Effect.gen(function* () {
      const get = yield* serveBuild({});

      const response = yield* get(`https://hub.test${STUDIO_RELAY_PATH}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/javascript/);
      expect(yield* Effect.promise(() => response.text())).toContain("studio:response");
    }),
  );
});
