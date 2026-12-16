import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, assert, describe, it } from "@effect/vitest";
import {
  ADDON_FILES,
  AuthOrchestrationReadScope,
  EnvironmentId,
  WsRpcGroup,
  addonFileHash,
  encodeAddonManifest,
  installedExtension,
  isExtensionRpcMethod,
  lateExtensionRpcGroup,
  resetInstalledExtensionForTest,
  type AddonExpectation,
  type AddonManifest,
  type WorkUpdateTokenResult,
} from "@t3tools/contracts";
import { EXTENSION_API_VERSION } from "@t3tools/extension-api";
import type { RegisterServerExtension } from "@t3tools/extension-api/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import {
  buildAddon,
  generateAddonKeyPair,
  signAddonManifest,
} from "../../../../../scripts/lib/addon-build.ts";
import { requiredScopeForRpcMethod } from "../../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SignedHttpClient from "../../signedHttp/SignedHttpClient.ts";
import * as WorkUpdateToken from "../../workUpdates/WorkUpdateToken.ts";
import * as ServerExtensionHost from "../ServerExtensionHost.ts";
import { AddonFetchFailure, type AddonFetch, makeLoader, resolveAddon } from "./AddonLoader.ts";

const REPO_ROOT = new URL("../../../../../", import.meta.url).pathname;
const FIXTURE = `${REPO_ROOT}packages/extension-api/fixtures/example`;
const text = (value: string) => new TextEncoder().encode(value);

const baseServices = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3code-addon-test-" });
const testServices = configLayer.pipe(Layer.provideMerge(baseServices));

/** A small signed add-on, in memory, for the resolution tests. */
const makeSignedAddon = async (overrides: Partial<AddonManifest> = {}) => {
  const keys = await generateAddonKeyPair();
  const files = new Map(ADDON_FILES.map((name) => [name, text(`// ${name}\n`)]));
  const manifest: AddonManifest = {
    id: "work",
    truhubVersion: "0.4.0",
    apiVersion: 1,
    addonVersion: "0.4.0+1",
    files: Object.fromEntries(
      await Promise.all(
        [...files].map(async ([name, bytes]) => [name, await addonFileHash(bytes)]),
      ),
    ),
    ...overrides,
  };
  const manifestBytes = encodeAddonManifest(manifest);
  const channelFiles = new Map<string, Uint8Array>([
    ...files,
    ["manifest.json", manifestBytes],
    ["manifest.sig", await signAddonManifest(manifestBytes, keys.privateKey)],
  ]);
  const expected: AddonExpectation = {
    id: "work",
    truhubVersion: "0.4.0",
    apiVersion: 1,
    publicKey: keys.publicKey,
  };
  return { channelFiles, expected };
};

const serve =
  (files: ReadonlyMap<string, Uint8Array>): AddonFetch =>
  (file) => {
    const bytes = files.get(file);
    return bytes === undefined
      ? Effect.fail(new AddonFetchFailure({ kind: "not-published", detail: file }))
      : Effect.succeed(bytes);
  };

const offline = Effect.fail(new AddonFetchFailure({ kind: "offline", detail: "test" }));

describe("resolveAddon", () => {
  it.effect("takes the channel's verified copy and caches it", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = path.join(config.stateDir, "addons", "work", "0.4.0");

      const first = yield* resolveAddon({
        expected,
        cacheDir,
        channel: Effect.succeed(serve(channelFiles)),
      });
      assert.strictEqual(Option.getOrThrow(first).source, "channel");
      assert.deepStrictEqual(
        (yield* fs.readDirectory(cacheDir)).toSorted(),
        [...channelFiles.keys()].toSorted(),
      );

      // Offline: the last verified copy for this version loads.
      const second = yield* resolveAddon({ expected, cacheDir, channel: offline });
      assert.strictEqual(Option.getOrThrow(second).source, "cache");
      assert.strictEqual(Option.getOrThrow(second).addon.manifest.addonVersion, "0.4.0+1");
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("refuses a tampered channel copy and falls back to the verified cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const cacheDir = path.join(config.stateDir, "addons", "work", "0.4.0");
      yield* resolveAddon({ expected, cacheDir, channel: Effect.succeed(serve(channelFiles)) });

      const tampered = new Map(channelFiles);
      tampered.set("server.js", text("globalThis.pwned = true;\n"));
      const result = yield* resolveAddon({
        expected,
        cacheDir,
        channel: Effect.succeed(serve(tampered)),
      });
      const resolved = Option.getOrThrow(result);
      assert.strictEqual(resolved.source, "cache");
      assert.deepStrictEqual(resolved.addon.files.get("server.js"), channelFiles.get("server.js"));
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("loads nothing from a cache changed on disk, or signed by another key", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = path.join(config.stateDir, "addons", "work", "0.4.0");
      yield* resolveAddon({ expected, cacheDir, channel: Effect.succeed(serve(channelFiles)) });

      const otherKey = yield* Effect.promise(() => generateAddonKeyPair());
      const wrongKey = yield* resolveAddon({
        expected: { ...expected, publicKey: otherKey.publicKey },
        cacheDir,
        channel: offline,
      });
      assert.isTrue(Option.isNone(wrongKey));

      yield* fs.writeFileString(path.join(cacheDir, "web.js"), "// changed\n");
      assert.isTrue(Option.isNone(yield* resolveAddon({ expected, cacheDir, channel: offline })));

      yield* fs.writeFile(path.join(cacheDir, "web.js"), channelFiles.get("web.js")!);
      assert.isTrue(Option.isSome(yield* resolveAddon({ expected, cacheDir, channel: offline })));
      yield* fs.writeFileString(path.join(cacheDir, "extra.js"), "1");
      assert.isTrue(Option.isNone(yield* resolveAddon({ expected, cacheDir, channel: offline })));
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("loads nothing for another app version, even from its own cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() =>
        makeSignedAddon({ truhubVersion: "0.3.9" }),
      );
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const cacheDir = path.join(config.stateDir, "addons", "work", "0.4.0");
      const result = yield* resolveAddon({
        expected,
        cacheDir,
        channel: Effect.succeed(serve(channelFiles)),
      });
      assert.isTrue(Option.isNone(result));
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("without access, loads nothing and removes the cached copy", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = path.join(config.stateDir, "addons", "work", "0.4.0");
      yield* resolveAddon({ expected, cacheDir, channel: Effect.succeed(serve(channelFiles)) });

      const result = yield* resolveAddon({
        expected,
        cacheDir,
        channel: Effect.fail(new AddonFetchFailure({ kind: "denied", detail: "disabled" })),
      });
      assert.isTrue(Option.isNone(result));
      assert.isFalse(yield* fs.exists(cacheDir));
    }).pipe(Effect.provide(testServices)),
  );
});

const hostServices = Layer.mergeAll(
  Layer.succeed(SignedHttpClient.SignedHttpClient, {
    baseUrl: Effect.succeedNone,
  } as unknown as SignedHttpClient.SignedHttpClient["Service"]),
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-addon")),
  } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
  ServerSecretStore.layer,
).pipe(Layer.provideMerge(configLayer), Layer.provideMerge(baseServices));

const TOKEN = "feed-token";
const VERSION = "9.9.9-addon-test";

/**
 * A stand-in for TruSphere's private channel: the add-on route wants the feed token and redirects
 * to storage, which refuses any request that still carries it.
 */
const fakeChannel = (dir: string) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/api/v1/trucode/updates/work-addon/:version/:file",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.authorization !== `Bearer ${TOKEN}`) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const params = yield* HttpRouter.params;
        if (params.version !== VERSION) return HttpServerResponse.empty({ status: 404 });
        return HttpServerResponse.redirect(`/storage/${params.file}`, { status: 302 });
      }),
    ),
    HttpRouter.add(
      "GET",
      "/storage/:file",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.authorization !== undefined) {
          return HttpServerResponse.empty({ status: 400 });
        }
        const params = yield* HttpRouter.params;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const bytes = yield* fs.readFile(path.join(dir, String(params.file))).pipe(Effect.option);
        return Option.match(bytes, {
          onNone: () => HttpServerResponse.empty({ status: 404 }),
          onSome: (body) => HttpServerResponse.uint8Array(body),
        });
      }),
    ),
  ).pipe(Layer.provideMerge(NodeHttpPlatform.layer));

const tokens = (result: (feedUrl: string) => WorkUpdateTokenResult, feedUrl: string) =>
  Layer.succeed(
    WorkUpdateToken.WorkUpdateToken,
    WorkUpdateToken.WorkUpdateToken.of({ issue: () => Effect.succeed(result(feedUrl)) }),
  );

describe.runIf(installedExtension() === null)("the example extension as a runtime add-on", () => {
  afterAll(() => resetInstalledExtensionForTest());

  it.live("downloads, verifies and installs it; its RPC, agent tool and web files work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-addon-build-" });
      const keys = yield* Effect.promise(() => generateAddonKeyPair());
      yield* Effect.promise(async () => {
        await buildAddon({
          extensionDir: FIXTURE,
          outDir: dir,
          id: "example",
          truhubVersion: VERSION,
        });
      });
      const manifestBytes = yield* fs.readFile(path.join(dir, "manifest.json"));
      yield* fs.writeFile(
        path.join(dir, "manifest.sig"),
        yield* Effect.promise(() => signAddonManifest(manifestBytes, keys.privateKey)),
      );

      const server = yield* Layer.build(
        HttpRouter.serve(fakeChannel(dir), { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const address = Context.get(server, HttpServer.HttpServer).address;
      if (address._tag === "UnixPathAddress") return yield* Effect.die("expected TCP address");
      const feedUrl = `http://127.0.0.1:${address.port}/api/v1/trucode/updates/work/`;
      const expected: AddonExpectation = {
        id: "example",
        truhubVersion: VERSION,
        apiVersion: EXTENSION_API_VERSION,
        publicKey: keys.publicKey,
      };
      const noop: RegisterServerExtension = () => Effect.void;

      // Without access: no add-on, and the app stays without an extension.
      const deniedHost = yield* ServerExtensionHost.makeHost(null, noop);
      const denied = yield* makeLoader(expected).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ServerExtensionHost.ServerExtensionHost, deniedHost),
            tokens(() => ({ _tag: "Refused", problem: "disabled", detail: "flag off" }), feedUrl),
            FetchHttpClient.layer,
          ),
        ),
      );
      yield* denied.settled;
      assert.isTrue(Option.isNone(yield* denied.running));
      assert.isNull(installedExtension());

      // With access: the add-on comes from the channel and runs.
      const host = yield* ServerExtensionHost.makeHost(null, noop);
      const loader = yield* makeLoader(expected).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ServerExtensionHost.ServerExtensionHost, host),
            tokens(
              (url) => ({ _tag: "Granted", feedUrl: url, token: TOKEN, expiresIn: 900 }),
              feedUrl,
            ),
            FetchHttpClient.layer,
          ),
        ),
      );
      yield* loader.settled;
      const running = Option.getOrThrow(yield* loader.running);
      assert.strictEqual(running.source, "channel");
      assert.deepStrictEqual(running.webJs, yield* fs.readFile(path.join(dir, "web.js")));

      // The registry, the socket groups and authorization see it.
      assert.strictEqual(installedExtension()?.id, "example");
      assert.isTrue(isExtensionRpcMethod("ext.example.ping"));
      assert.isNotNull(lateExtensionRpcGroup(WsRpcGroup));
      assert.strictEqual(requiredScopeForRpcMethod("ext.example.ping"), AuthOrchestrationReadScope);

      // Its RPC and agent tool answer through the host.
      const current = yield* host.current;
      assert.deepStrictEqual(current.activeId, Option.some("example"));
      const ping = current.rpcHandlers["ext.example.ping"] as unknown as (
        payload: unknown,
        options: unknown,
      ) => Effect.Effect<unknown>;
      assert.deepStrictEqual(yield* ping({ name: "Ada" }, {}), {
        greeting: "Hello, Ada",
        environmentId: "environment-addon",
      });
      assert.deepStrictEqual(
        current.tools.map((tool) => tool.name),
        ["ext_example_greet"],
      );
      assert.deepStrictEqual(yield* current.tools[0]!.handle({ name: "Lin" }), {
        greeting: "Hello, Lin",
      });
      const later = yield* host.installedLater;
      assert.deepStrictEqual(later.activeId, Option.some("example"));
    }).pipe(Effect.scoped, Effect.provide(hostServices)),
  );
});
