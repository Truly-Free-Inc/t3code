import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, assert, describe, it } from "@effect/vitest";
import {
  ADDON_FILES,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  WsRpcGroup,
  addonFileHash,
  addonWebRoute,
  clientRpcRequiredScopes,
  encodeAddonManifest,
  installedExtension,
  isExtensionAvailable,
  isExtensionRpcMethod,
  lateExtensionRpcGroup,
  type AddonExpectation,
  type AddonManifest,
} from "@t3tools/contracts";
import { resetInstalledExtensionForTest } from "@t3tools/contracts/testing/extension";
import { EXTENSION_API_VERSION } from "@t3tools/extension-api";
import type { RegisterServerExtension } from "@t3tools/extension-api/server";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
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
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { requiredScopeForRpcMethod } from "../../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as KevBinding from "../../bots/KevBinding.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as SignedHttpClient from "../../signedHttp/SignedHttpClient.ts";
import * as WorkUpdateToken from "../../workUpdates/WorkUpdateToken.ts";
import * as ServerExtensionHost from "../ServerExtensionHost.ts";
import {
  AddonFetchFailure,
  AddonLoader,
  type AddonFetch,
  type AddonResolution,
  compareAddonVersions,
  liveChannel,
  makeLoader,
  resolveAddon,
  routeLayer,
} from "./AddonLoader.ts";

const REPO_ROOT = new URL("../../../../../", import.meta.url).pathname;
const FIXTURE = `${REPO_ROOT}packages/extension-api/fixtures/example`;
const text = (value: string) => new TextEncoder().encode(value);

const baseServices = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3code-addon-test-" });
const testServices = configLayer.pipe(Layer.provideMerge(baseServices));

type Keys = Awaited<ReturnType<typeof generateAddonKeyPair>>;

/** A small signed add-on, in memory, for the resolution tests. */
const makeSignedAddon = async (
  overrides: Partial<AddonManifest> = {},
  options: { readonly keys?: Keys; readonly content?: string } = {},
) => {
  const keys = options.keys ?? (await generateAddonKeyPair());
  const files = new Map(
    ADDON_FILES.map((name) => [name, text(`// ${name}${options.content ?? ""}\n`)]),
  );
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
  return { channelFiles, expected, keys };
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
const ACCOUNT = Option.some("account-a");

const addonRoot = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "addons", "work");
});

const resolve = (
  expected: AddonExpectation,
  root: string,
  channel: Effect.Effect<AddonFetch, AddonFetchFailure>,
  account: Option.Option<string> = ACCOUNT,
) => resolveAddon({ expected, root, account, channel });

const loaded = (resolution: AddonResolution) => {
  assert.strictEqual(resolution._tag, "Loaded");
  return resolution as Extract<AddonResolution, { readonly _tag: "Loaded" }>;
};

describe("resolveAddon", () => {
  it.effect("takes the channel's verified copy as a generation, and falls back to it offline", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;

      const first = loaded(yield* resolve(expected, root, Effect.succeed(serve(channelFiles))));
      assert.strictEqual(first.source, "channel");
      const digest = first.addon.manifestSha256;
      assert.strictEqual(
        digest,
        yield* Effect.promise(() => addonFileHash(channelFiles.get("manifest.json")!)),
      );
      const versionDir = path.join(root, "0.4.0");
      assert.deepStrictEqual((yield* fs.readDirectory(versionDir)).toSorted(), [digest, "current"]);
      assert.strictEqual(
        (yield* fs.readFileString(path.join(versionDir, "current"))).trim(),
        digest,
      );
      assert.deepStrictEqual(
        (yield* fs.readDirectory(path.join(versionDir, digest))).toSorted(),
        [...channelFiles.keys()].toSorted(),
      );

      // Offline: the last verified copy for this version loads.
      const second = loaded(yield* resolve(expected, root, offline));
      assert.strictEqual(second.source, "cache");
      assert.strictEqual(second.addon.manifest.addonVersion, "0.4.0+1");
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("refuses a tampered channel copy and falls back to the verified cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));

      const tampered = new Map(channelFiles);
      tampered.set("server.js", text("globalThis.pwned = true;\n"));
      const result = loaded(yield* resolve(expected, root, Effect.succeed(serve(tampered))));
      assert.strictEqual(result.source, "cache");
      assert.deepStrictEqual(result.addon.files.get("server.js"), channelFiles.get("server.js"));
    }).pipe(Effect.provide(testServices)),
  );

  it.effect(
    "loads nothing from a cache changed on disk, linked elsewhere, too large, or signed by another key",
    () =>
      Effect.gen(function* () {
        const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
        const root = yield* addonRoot;
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const first = loaded(yield* resolve(expected, root, Effect.succeed(serve(channelFiles))));
        const dir = path.join(root, "0.4.0", first.addon.manifestSha256);
        const cachedIsUsable = Effect.map(
          resolve(expected, root, offline),
          (r) => r._tag === "Loaded",
        );

        const otherKey = yield* Effect.promise(() => generateAddonKeyPair());
        assert.strictEqual(
          (yield* resolve({ ...expected, publicKey: otherKey.publicKey }, root, offline))._tag,
          "None",
        );

        const webJs = path.join(dir, "web.js");
        yield* fs.writeFileString(webJs, "// changed\n");
        assert.isFalse(yield* cachedIsUsable);
        yield* fs.writeFile(webJs, channelFiles.get("web.js")!);
        assert.isTrue(yield* cachedIsUsable);

        yield* fs.writeFileString(path.join(dir, "extra.js"), "1");
        assert.isFalse(yield* cachedIsUsable);
        yield* fs.remove(path.join(dir, "extra.js"));

        // A link to a file with the right bytes is still not a cached file.
        const outside = path.join(root, "outside-web.js");
        yield* fs.writeFile(outside, channelFiles.get("web.js")!);
        yield* fs.remove(webJs);
        yield* fs.symlink(outside, webJs);
        assert.isFalse(yield* cachedIsUsable);
        yield* fs.remove(webJs);
        yield* fs.writeFile(webJs, channelFiles.get("web.js")!);

        yield* fs.writeFile(path.join(dir, "manifest.sig"), new Uint8Array(2048));
        assert.isFalse(yield* cachedIsUsable);
      }).pipe(Effect.provide(testServices)),
  );

  it.effect("loads nothing for another app version, even from its own cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() =>
        makeSignedAddon({ truhubVersion: "0.3.9" }),
      );
      const root = yield* addonRoot;
      const result = yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));
      assert.strictEqual(result._tag, "None");
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("a refusal removes every app version's cache, and keeps the replay floor", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));
      yield* fs.makeDirectory(path.join(root, "0.3.9", "a".repeat(64)), { recursive: true });

      const result = yield* resolve(
        expected,
        root,
        Effect.fail(new AddonFetchFailure({ kind: "denied", detail: "HTTP 403", status: 403 })),
      );
      assert.strictEqual(result._tag, "Denied");
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["state.json"]);
      const state = JSON.parse(yield* fs.readFileString(path.join(root, "state.json")));
      assert.strictEqual(state.accepted["0.4.0"].addonVersion, "0.4.0+1");
      assert.isUndefined(state.account);
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("an outage, or a refusal from the storage host, keeps the cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));
      for (const failure of [
        new AddonFetchFailure({ kind: "offline", detail: "HTTP 502", status: 502 }),
        new AddonFetchFailure({
          kind: "offline",
          detail: "HTTP 403",
          status: 403,
          origin: "storage",
        }),
        new AddonFetchFailure({ kind: "not-published", detail: "HTTP 404", status: 404 }),
      ]) {
        assert.strictEqual(
          loaded(yield* resolve(expected, root, Effect.fail(failure))).source,
          "cache",
        );
      }
    }).pipe(Effect.provide(testServices)),
  );

  it.effect(
    "refuses an older add-on, or other bytes at the same version, from the channel or the cache",
    () =>
      Effect.gen(function* () {
        const newer = yield* Effect.promise(() => makeSignedAddon({ addonVersion: "0.4.0+2" }));
        const keys = newer.keys;
        const older = yield* Effect.promise(() =>
          makeSignedAddon({ addonVersion: "0.4.0+1" }, { keys }),
        );
        const sibling = yield* Effect.promise(() =>
          makeSignedAddon({ addonVersion: "0.4.0+2" }, { keys, content: " other" }),
        );
        const expected = newer.expected;
        const root = yield* addonRoot;
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;

        const accepted = loaded(
          yield* resolve(expected, root, Effect.succeed(serve(newer.channelFiles))),
        );
        for (const replay of [older, sibling]) {
          const result = loaded(
            yield* resolve(expected, root, Effect.succeed(serve(replay.channelFiles))),
          );
          assert.strictEqual(result.source, "cache");
          assert.strictEqual(result.addon.manifestSha256, accepted.addon.manifestSha256);
        }

        // The floor is kept outside the cache: an older generation planted there does not load.
        const plantedRoot = path.join(root, "..", "planted");
        const planted = loaded(
          yield* resolve(expected, plantedRoot, Effect.succeed(serve(older.channelFiles))),
        );
        assert.strictEqual(planted.addon.manifest.addonVersion, "0.4.0+1");
        yield* fs.copyFile(path.join(root, "state.json"), path.join(plantedRoot, "state.json"));
        assert.strictEqual((yield* resolve(expected, plantedRoot, offline))._tag, "None");

        // A higher version is the way forward, and rolls back by publishing past the bad one.
        const next = yield* Effect.promise(() =>
          makeSignedAddon({ addonVersion: "0.4.0+3" }, { keys }),
        );
        assert.strictEqual(
          loaded(yield* resolve(expected, root, Effect.succeed(serve(next.channelFiles)))).source,
          "channel",
        );
      }).pipe(Effect.provide(testServices)),
  );

  it.effect("uses the cache only for the account it was authorized for", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));

      assert.strictEqual(
        (yield* resolve(expected, root, offline, Option.some("account-b")))._tag,
        "Unbound",
      );
      const neverCalled = Effect.die("the channel is not asked without a binding");
      assert.strictEqual(
        (yield* resolve(expected, root, neverCalled, Option.none()))._tag,
        "Unbound",
      );
      assert.strictEqual(loaded(yield* resolve(expected, root, offline)).source, "cache");
      // TruSphere not knowing the account is not a refusal: nothing loads, nothing is deleted.
      const unbound = Effect.fail(new AddonFetchFailure({ kind: "unbound", detail: "token" }));
      assert.strictEqual((yield* resolve(expected, root, unbound))._tag, "Unbound");
      assert.strictEqual(loaded(yield* resolve(expected, root, offline)).source, "cache");
    }).pipe(Effect.provide(testServices)),
  );

  it.effect("gives a download one deadline, then takes the cache", () =>
    Effect.gen(function* () {
      const { channelFiles, expected } = yield* Effect.promise(() => makeSignedAddon());
      const root = yield* addonRoot;
      yield* resolve(expected, root, Effect.succeed(serve(channelFiles)));
      const asked = yield* Deferred.make<void>();
      // Each file answers, but slowly: no single request times out, the download as a whole does.
      const stalling: AddonFetch = (file) =>
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Effect.sleep("50 seconds")),
          Effect.andThen(serve(channelFiles)(file)),
        );
      const fiber = yield* resolve(expected, root, Effect.succeed(stalling)).pipe(Effect.forkChild);
      yield* Deferred.await(asked);
      yield* TestClock.adjust("3 minutes");
      assert.strictEqual(loaded(yield* Fiber.join(fiber)).source, "cache");
    }).pipe(Effect.provide(testServices)),
  );

  it("orders add-on versions by semver, then build metadata", () => {
    for (const [lower, higher] of [
      ["0.4.0+1", "0.4.0+2"],
      ["0.4.0+9", "0.4.0+10"],
      ["0.4.0", "0.4.0+1"],
      ["0.4.0+9", "0.4.1"],
      ["0.4.0-beta.1", "0.4.0"],
    ] as const) {
      assert.strictEqual(compareAddonVersions(lower, higher), -1, `${lower} < ${higher}`);
      assert.strictEqual(compareAddonVersions(higher, lower), 1, `${higher} > ${lower}`);
    }
    assert.strictEqual(compareAddonVersions("0.4.0+2", "0.4.0+2"), 0);
  });
});

// ── The private channel's answers ──────────────────────────────────────────────────────────────

type Reply = "ok" | number;

interface ChannelBehaviour {
  /** TruSphere's own answer to the add-on route, per request: a status, or a redirect to storage. */
  readonly feed: Array<Reply>;
  /** The storage host's answer: a status, or the file. */
  storage: Reply;
  /** Bytes served for a file instead of the real one; `streamed` drops the length header. */
  body?: { readonly bytes: Uint8Array; readonly streamed: boolean };
  readonly tokensSeen: Array<string | undefined>;
}

const TOKEN = "feed-token";
const VERSION = "9.9.9-addon-test";

/**
 * A stand-in for TruSphere's private channel: the add-on route wants the feed token and redirects
 * to storage, which refuses any request that still carries it.
 */
const fakeChannel = (dir: string, behaviour?: ChannelBehaviour) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/api/v1/trucode/updates/work-addon/:version/:file",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        behaviour?.tokensSeen.push(request.headers.authorization);
        const next = behaviour?.feed.shift() ?? "ok";
        if (next !== "ok") return HttpServerResponse.empty({ status: next });
        if (!request.headers.authorization?.startsWith(`Bearer ${TOKEN}`)) {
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
        if (behaviour !== undefined && behaviour.storage !== "ok") {
          return HttpServerResponse.empty({ status: behaviour.storage });
        }
        if (behaviour?.body !== undefined) {
          const { bytes, streamed } = behaviour.body;
          return streamed
            ? HttpServerResponse.stream(Stream.make(bytes.subarray(0, 1024), bytes.subarray(1024)))
            : HttpServerResponse.uint8Array(bytes);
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

const serveChannel = (dir: string, behaviour?: ChannelBehaviour) =>
  Effect.gen(function* () {
    const server = yield* Layer.build(
      HttpRouter.serve(fakeChannel(dir, behaviour), {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
    );
    const address = Context.get(server, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") return yield* Effect.die("expected TCP address");
    return `http://127.0.0.1:${address.port}/api/v1/trucode/updates/work/`;
  });

type TokenAnswer = WorkUpdateToken.WorkUpdateTokenOutcome;

/** TruSphere's token answers, in order; the last repeats. Counts the asks. */
const tokens = (
  answers: ReadonlyArray<(feedUrl: string) => TokenAnswer>,
  feedUrl: string,
  asked?: Ref.Ref<number>,
) => {
  let index = 0;
  return Layer.succeed(
    WorkUpdateToken.WorkUpdateToken,
    WorkUpdateToken.WorkUpdateToken.of({
      issue: () =>
        Effect.suspend(() => {
          const answer = answers[Math.min(index, answers.length - 1)]!;
          index += 1;
          return (asked === undefined ? Effect.void : Ref.update(asked, (n) => n + 1)).pipe(
            Effect.as(answer(feedUrl)),
          );
        }),
    }),
  );
};

const granted = (feedUrl: string): TokenAnswer => ({
  _tag: "Granted",
  feedUrl,
  token: TOKEN,
  expiresIn: 900,
});
const refusedWith =
  (problem: "disabled" | "not-connected" | "error", status?: number) => (): TokenAnswer => ({
    _tag: "Refused",
    problem,
    detail: "test",
    ...(status === undefined ? {} : { status }),
  });

/** One file through the live channel: what it answered, and how often a token was asked for. */
const fetchThroughChannel = (
  dir: string,
  answers: ReadonlyArray<(feedUrl: string) => TokenAnswer>,
  behaviour: ChannelBehaviour,
  file = "manifest.json",
) =>
  Effect.gen(function* () {
    const feedUrl = yield* serveChannel(dir, behaviour);
    const asked = yield* Ref.make(0);
    const exit = yield* liveChannel(VERSION).pipe(
      Effect.flatMap((fetch) => fetch(file)),
      Effect.provide(Layer.merge(tokens(answers, feedUrl, asked), FetchHttpClient.layer)),
      Effect.exit,
    );
    const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
    return { exit, failure, asked: yield* Ref.get(asked) };
  });

const behaviour = (overrides: Partial<ChannelBehaviour> = {}): ChannelBehaviour => ({
  feed: [],
  storage: "ok",
  tokensSeen: [],
  ...overrides,
});

describe("the private channel", () => {
  const withChannelDir = <A, E, R>(body: (dir: string) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-addon-channel-" });
      yield* fs.writeFileString(path.join(dir, "manifest.json"), "{}\n");
      return yield* body(dir);
    }).pipe(Effect.scoped, Effect.provide(baseServices));

  it.live("tells TruSphere's refusal, a stale token and an outage apart at the token route", () =>
    withChannelDir((dir) =>
      Effect.gen(function* () {
        const denied = yield* fetchThroughChannel(dir, [refusedWith("disabled", 403)], behaviour());
        assert.include(denied.failure, { kind: "denied", status: 403, origin: "trusphere" });

        // A 401 is asked again once; a second 401 is a refusal.
        const stale = yield* fetchThroughChannel(
          dir,
          [refusedWith("not-connected", 401)],
          behaviour(),
        );
        assert.include(stale.failure, { kind: "denied", status: 401 });
        assert.strictEqual(stale.asked, 2);
        const renewed = yield* fetchThroughChannel(
          dir,
          [refusedWith("not-connected", 401), granted],
          behaviour(),
        );
        assert.isTrue(Exit.isSuccess(renewed.exit));

        const unbound = yield* fetchThroughChannel(
          dir,
          [refusedWith("not-connected")],
          behaviour(),
        );
        assert.include(unbound.failure, { kind: "unbound" });
        const outage = yield* fetchThroughChannel(dir, [refusedWith("error", 502)], behaviour());
        assert.include(outage.failure, { kind: "offline", status: 502 });
      }),
    ),
  );

  it.live("reads the feed's answers as the desktop's Work feed does", () =>
    withChannelDir((dir) =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<[number, AddonFetchFailure["kind"]]> = [
          [403, "denied"],
          [404, "not-published"],
          [500, "offline"],
          [503, "offline"],
        ];
        for (const [status, kind] of cases) {
          const { failure } = yield* fetchThroughChannel(
            dir,
            [granted],
            behaviour({ feed: [status] }),
          );
          assert.include(failure, { kind, status, origin: "trusphere" }, `HTTP ${status}`);
        }

        // A 401 asks for a fresh token once and retries; a second 401 is a refusal.
        const once = behaviour({ feed: [401] });
        const retried = yield* fetchThroughChannel(dir, [granted], once);
        assert.isTrue(Exit.isSuccess(retried.exit));
        assert.strictEqual(retried.asked, 2);
        const twice = yield* fetchThroughChannel(dir, [granted], behaviour({ feed: [401, 401] }));
        assert.include(twice.failure, { kind: "denied", status: 401 });

        // The token went to TruSphere and nowhere else: storage refuses any request carrying it.
        assert.deepStrictEqual(once.tokensSeen, [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
      }),
    ),
  );

  it.live("never reads the storage host's failures as a refusal", () =>
    withChannelDir((dir) =>
      Effect.gen(function* () {
        for (const status of [401, 403, 404, 500]) {
          const { failure } = yield* fetchThroughChannel(
            dir,
            [granted],
            behaviour({ storage: status }),
          );
          assert.include(failure, { kind: "offline", status, origin: "storage" }, `HTTP ${status}`);
        }
      }),
    ),
  );

  it.live("stops reading a file past its cap, with or without a length", () =>
    withChannelDir((dir) =>
      Effect.gen(function* () {
        for (const [file, size] of [
          ["manifest.json", 64 * 1024 + 1],
          ["manifest.sig", 1025],
        ] as const) {
          for (const streamed of [false, true]) {
            const { failure } = yield* fetchThroughChannel(
              dir,
              [granted],
              behaviour({ body: { bytes: new Uint8Array(size), streamed } }),
              file,
            );
            assert.include(failure, { kind: "offline", detail: `${file} is too large` });
          }
        }
        const fits = yield* fetchThroughChannel(
          dir,
          [granted],
          behaviour({ body: { bytes: new Uint8Array(1024), streamed: true } }),
          "manifest.sig",
        );
        assert.isTrue(Exit.isSuccess(fits.exit));
      }),
    ),
  );
});

// ── The loader, end to end ─────────────────────────────────────────────────────────────────────

const hostServices = Layer.mergeAll(
  Layer.succeed(SignedHttpClient.SignedHttpClient, {
    baseUrl: Effect.succeedNone,
  } as unknown as SignedHttpClient.SignedHttpClient["Service"]),
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-addon")),
  } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
  ServerSecretStore.layer,
).pipe(Layer.provideMerge(configLayer), Layer.provideMerge(baseServices));

const binding = (account: Ref.Ref<Option.Option<string>>) =>
  Layer.succeed(KevBinding.KevBinding, {
    account: Ref.get(account),
  } as unknown as KevBinding.KevBinding["Service"]);

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(configLayer),
  Layer.provide(baseServices),
);

describe("the loader", () => {
  it.effect("checks access again every 6 hours, and as soon as another account binds", () =>
    Effect.gen(function* () {
      const keys = yield* Effect.promise(() => generateAddonKeyPair());
      const account = yield* Ref.make(Option.some("account-a"));
      const asked = yield* Queue.unbounded<void>();
      const loader = yield* makeLoader({
        id: "work",
        truhubVersion: "0.4.0",
        apiVersion: 1,
        publicKey: keys.publicKey,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              ServerExtensionHost.ServerExtensionHost,
              ServerExtensionHost.noExtensionHost,
            ),
            Layer.succeed(
              WorkUpdateToken.WorkUpdateToken,
              WorkUpdateToken.WorkUpdateToken.of({
                issue: () =>
                  Queue.offer(asked, undefined).pipe(Effect.as(refusedWith("not-connected")())),
              }),
            ),
            binding(account),
            FetchHttpClient.layer,
          ),
        ),
      );
      yield* loader.settled;
      yield* Queue.take(asked);

      yield* TestClock.adjust("5 minutes");
      assert.strictEqual(yield* Queue.size(asked), 0);

      yield* Ref.set(account, Option.some("account-b"));
      yield* TestClock.adjust("1 minute");
      yield* Queue.take(asked);

      yield* TestClock.adjust("6 hours");
      yield* Queue.take(asked);
    }).pipe(Effect.scoped, Effect.provide(testServices)),
  );

  it.effect("clears what a crash left in the cache when it starts", () =>
    Effect.gen(function* () {
      const root = yield* addonRoot;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const versionDir = path.join(root, "0.4.0");
      const current = "b".repeat(64);
      yield* fs.makeDirectory(path.join(versionDir, current), { recursive: true });
      yield* fs.makeDirectory(path.join(versionDir, "a".repeat(64)), { recursive: true });
      yield* fs.makeDirectory(path.join(versionDir, ".staging-abc"), { recursive: true });
      yield* fs.writeFileString(path.join(versionDir, ".current-x.tmp"), current);
      yield* fs.writeFileString(path.join(versionDir, "current"), `${current}\n`);
      yield* fs.writeFileString(path.join(root, ".state.json-x.tmp"), "{}");

      const loader = yield* makeLoader({
        id: "work",
        truhubVersion: "0.4.0",
        apiVersion: 1,
        publicKey: "",
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              ServerExtensionHost.ServerExtensionHost,
              ServerExtensionHost.noExtensionHost,
            ),
            tokens([refusedWith("error")], ""),
            binding(yield* Ref.make(Option.none<string>())),
            FetchHttpClient.layer,
          ),
        ),
      );
      yield* loader.settled;
      assert.deepStrictEqual((yield* fs.readDirectory(versionDir)).toSorted(), [
        current,
        "current",
      ]);
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["0.4.0"]);
    }).pipe(Effect.scoped, Effect.provide(testServices)),
  );
});

describe.runIf(installedExtension() === null)("the example extension as a runtime add-on", () => {
  afterAll(() => resetInstalledExtensionForTest());

  it.live(
    "downloads, verifies and installs it; its RPC, tool and web files work; losing access turns it off",
    () =>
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
        const feedUrl = yield* serveChannel(dir);
        const expected: AddonExpectation = {
          id: "example",
          truhubVersion: VERSION,
          apiVersion: EXTENSION_API_VERSION,
          publicKey: keys.publicKey,
        };
        const noop: RegisterServerExtension = () => Effect.void;
        const account = yield* Ref.make(Option.some("account-a"));

        // Without access: no add-on, and the app stays without an extension.
        const deniedHost = yield* ServerExtensionHost.makeHost(null, noop);
        const denied = yield* makeLoader(expected).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ServerExtensionHost.ServerExtensionHost, deniedHost),
              tokens([refusedWith("disabled", 403)], feedUrl),
              binding(account),
              FetchHttpClient.layer,
            ),
          ),
        );
        yield* denied.settled;
        assert.isTrue(Option.isNone(yield* denied.running));
        assert.isNull(installedExtension());

        // With access: the add-on comes from the channel and runs. Access is then refused.
        let answer: (feedUrl: string) => TokenAnswer = granted;
        const host = yield* ServerExtensionHost.makeHost(null, noop);
        const loader = yield* makeLoader(expected).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ServerExtensionHost.ServerExtensionHost, host),
              tokens([(url) => answer(url)], feedUrl),
              binding(account),
              FetchHttpClient.layer,
            ),
          ),
        );
        yield* loader.settled;
        const running = Option.getOrThrow(yield* loader.running);
        assert.strictEqual(running.source, "channel");
        assert.deepStrictEqual(
          running.webFiles["web.js"],
          yield* fs.readFile(path.join(dir, "web.js")),
        );

        // The registry, the socket groups and authorization see it.
        assert.strictEqual(installedExtension()?.id, "example");
        assert.isTrue(isExtensionRpcMethod("ext.example.ping"));
        assert.isNotNull(lateExtensionRpcGroup(WsRpcGroup));
        assert.strictEqual(
          requiredScopeForRpcMethod("ext.example.ping"),
          AuthOrchestrationReadScope,
        );
        // It acts as the server's bound person: a narrowed client (read-only, paired) may not call it.
        assert.deepStrictEqual(clientRpcRequiredScopes("ext.example.ping", {}), [
          AuthOrchestrationReadScope,
          AuthSettingsWriteScope,
        ]);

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

        // Its web files, through the real route: the owner's session only, one generation only.
        const auth = yield* Layer.build(authLayer).pipe(
          Effect.map((context) => Context.get(context, EnvironmentAuth.EnvironmentAuth)),
        );
        const owner = yield* auth.issueSession({
          scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
        });
        const narrowed = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
        const routeServer = yield* Layer.build(
          HttpRouter.serve(routeLayer, { disableListenLog: true, disableLogger: true }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(AddonLoader, loader),
                Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth),
              ),
            ),
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const client = Context.get(routeServer, HttpClient.HttpClient);
        const get = (
          file: "web.js" | "manifest.sig",
          token?: string,
          digest = running.manifestSha256,
        ) =>
          client.execute(
            HttpClientRequest.get(addonWebRoute(digest, file)).pipe(
              token === undefined ? (request) => request : HttpClientRequest.bearerToken(token),
            ),
          );
        const served = yield* get("web.js", owner.token);
        assert.strictEqual(served.status, 200);
        assert.deepStrictEqual(
          new Uint8Array(yield* served.arrayBuffer),
          running.webFiles["web.js"],
        );
        assert.strictEqual((yield* get("manifest.sig", owner.token)).status, 200);
        assert.strictEqual((yield* get("web.js")).status, 401);
        assert.strictEqual((yield* get("web.js", narrowed.token)).status, 403);
        assert.strictEqual((yield* get("web.js", owner.token, "0".repeat(64))).status, 404);

        // Access refused on a recheck: entry points refuse, clients hide it, the cache is gone.
        const config = yield* ServerConfig.ServerConfig;
        const root = path.join(config.stateDir, "addons", "example");
        assert.isTrue(yield* fs.exists(path.join(root, VERSION)));
        answer = refusedWith("disabled", 403);
        yield* loader.recheck;
        assert.isFalse(isExtensionAvailable());
        assert.isFalse(Option.getOrThrow(yield* loader.running).available);
        assert.isTrue(Option.isNone((yield* host.current).activeId));
        assert.isFalse(yield* fs.exists(path.join(root, VERSION)));
        assert.strictEqual((yield* get("web.js", owner.token)).status, 404);

        // A new grant brings it back without a restart.
        answer = granted;
        yield* loader.recheck;
        assert.isTrue(isExtensionAvailable());
        assert.strictEqual((yield* get("web.js", owner.token)).status, 200);
        assert.deepStrictEqual(yield* ping({ name: "Ada" }, {}), {
          greeting: "Hello, Ada",
          environmentId: "environment-addon",
        });
      }).pipe(Effect.scoped, Effect.provide(hostServices)),
  );
});
