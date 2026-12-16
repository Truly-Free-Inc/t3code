/**
 * AddonLoader - downloads, verifies, caches and installs the runtime add-on. Nothing here ever
 * fails the server. See docs/internals/19_runtime-addon.md.
 * @module AddonLoader
 */
import {
  ADDON_FILES,
  ADDON_MANIFEST_FILE,
  ADDON_SIGNATURE_FILE,
  ADDON_WEB_ROUTE_PREFIX,
  AuthOrchestrationReadScope,
  addonFileUrl,
  type AddonExpectation,
  type AddonManifest,
  isBuildExtension,
  verifyAddonFiles,
  verifyAddonManifest,
} from "@t3tools/contracts";
import { EXTENSION_API_VERSION, type ExtensionContracts } from "@t3tools/extension-api";
import type { RegisterServerExtension } from "@t3tools/extension-api/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import packageJson from "../../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as WorkUpdateToken from "../../workUpdates/WorkUpdateToken.ts";
import * as ServerExtensionHost from "../ServerExtensionHost.ts";
import { publishServerHostModules } from "./hostModules.ts";

// Set by apps/server/vite.config.ts from TRUHUB_ADDON_PUBLIC_KEY; absent when running from source.
declare const __TRUHUB_ADDON_PUBLIC_KEY__: string | undefined;

/** The add-on this app loads: only Work exists (one add-on, from one place). */
const ADDON_ID = "work";

/** The Ed25519 public key compiled into this build, or "" when the build has none. */
const BUILD_ADDON_PUBLIC_KEY =
  typeof __TRUHUB_ADDON_PUBLIC_KEY__ === "string" ? __TRUHUB_ADDON_PUBLIC_KEY__.trim() : "";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT = Duration.seconds(60);

/** Why the channel gave no add-on. `denied`: no access, so no cached copy loads either. */
export class AddonFetchFailure extends Schema.TaggedError<AddonFetchFailure>()(
  "AddonFetchFailure",
  {
    kind: Schema.Literals(["offline", "denied", "not-published"]),
    /** Safe to log: a status or code, never a token or body. */
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class AddonImportError extends Schema.TaggedError<AddonImportError>()("AddonImportError", {
  cause: Schema.Defect(),
}) {}

/** One add-on file from the private channel. */
export type AddonFetch = (file: string) => Effect.Effect<Uint8Array, AddonFetchFailure>;

/** An add-on whose manifest, signature and every file were checked against this app. */
export interface VerifiedAddon {
  readonly manifest: AddonManifest;
  readonly manifestBytes: Uint8Array;
  readonly signature: Uint8Array;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

const verify = Effect.fn("AddonLoader.verify")(function* (
  expected: AddonExpectation,
  manifestBytes: Uint8Array,
  signature: Uint8Array,
  readFile: (name: string) => Effect.Effect<Uint8Array, AddonFetchFailure>,
) {
  const checked = yield* Effect.promise(() =>
    verifyAddonManifest({ manifest: manifestBytes, signature, expected }),
  );
  if (!checked.ok) return checked;
  const files = new Map<string, Uint8Array>();
  for (const name of Object.keys(checked.manifest.files)) {
    files.set(name, yield* readFile(name));
  }
  const filesChecked = yield* Effect.promise(() => verifyAddonFiles(checked.manifest, files));
  if (!filesChecked.ok) return filesChecked;
  return {
    ok: true as const,
    addon: { manifest: checked.manifest, manifestBytes, signature, files } satisfies VerifiedAddon,
  };
});

/** The add-on as the channel serves it, verified; None when the channel's copy is refused. */
const fromChannel = Effect.fn("AddonLoader.fromChannel")(function* (
  expected: AddonExpectation,
  fetch: AddonFetch,
) {
  const manifestBytes = yield* fetch(ADDON_MANIFEST_FILE);
  const signature = yield* fetch(ADDON_SIGNATURE_FILE);
  const result = yield* verify(expected, manifestBytes, signature, fetch);
  if (!result.ok) {
    yield* Effect.logError("the channel's add-on was refused", {
      reason: result.reason,
      detail: result.detail,
    });
    return Option.none<VerifiedAddon>();
  }
  return Option.some(result.addon);
});

const CACHE_FILES = new Set<string>([...ADDON_FILES, ADDON_MANIFEST_FILE, ADDON_SIGNATURE_FILE]);

/** The cached add-on for this version, verified again; None when absent or refused. */
const fromCache = Effect.fn("AddonLoader.fromCache")(function* (
  expected: AddonExpectation,
  dir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(dir).pipe(Effect.option);
  if (Option.isNone(entries)) return Option.none<VerifiedAddon>();
  const unexpected = entries.value.filter((name) => !CACHE_FILES.has(name));
  if (unexpected.length > 0) {
    yield* Effect.logError("the cached add-on was refused", {
      reason: "extra-file",
      detail: unexpected.join(", "),
    });
    return Option.none<VerifiedAddon>();
  }
  const read = (name: string) =>
    fs
      .readFile(path.join(dir, name))
      .pipe(
        Effect.mapError(
          (cause) =>
            new AddonFetchFailure({ kind: "not-published", detail: `cache: ${name}`, cause }),
        ),
      );
  const result = yield* Effect.gen(function* () {
    return yield* verify(
      expected,
      yield* read(ADDON_MANIFEST_FILE),
      yield* read(ADDON_SIGNATURE_FILE),
      read,
    );
  }).pipe(Effect.option);
  if (Option.isNone(result)) return Option.none<VerifiedAddon>();
  if (!result.value.ok) {
    yield* Effect.logError("the cached add-on was refused", {
      reason: result.value.reason,
      detail: result.value.detail,
    });
    return Option.none<VerifiedAddon>();
  }
  return Option.some(result.value.addon);
});

/** Replaces this version's cache with `addon`, all at once: a reader sees the old or the new. */
const writeCache = Effect.fn("AddonLoader.writeCache")(function* (
  dir: string,
  addon: VerifiedAddon,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = path.dirname(dir);
  yield* fs.makeDirectory(parent, { recursive: true });
  const staging = yield* fs.makeTempDirectory({ directory: parent, prefix: ".incoming-" });
  yield* fs.writeFile(path.join(staging, ADDON_MANIFEST_FILE), addon.manifestBytes);
  yield* fs.writeFile(path.join(staging, ADDON_SIGNATURE_FILE), addon.signature);
  for (const [name, bytes] of addon.files) yield* fs.writeFile(path.join(staging, name), bytes);
  const previous = `${dir}.previous-${path.basename(staging)}`;
  const hadPrevious = yield* fs.exists(dir);
  if (hadPrevious) yield* fs.rename(dir, previous);
  yield* fs.rename(staging, dir);
  if (hadPrevious) yield* fs.remove(previous, { recursive: true }).pipe(Effect.ignore);
});

export type AddonSource = "channel" | "cache";

/**
 * The verified add-on for this version: the channel's when it serves a valid one (cached for next
 * time), else the cache's. None without access, or when neither has a valid copy.
 */
export const resolveAddon = Effect.fn("AddonLoader.resolve")(function* (options: {
  readonly expected: AddonExpectation;
  readonly cacheDir: string;
  readonly channel: Effect.Effect<AddonFetch, AddonFetchFailure>;
}) {
  const remote = yield* options.channel.pipe(
    Effect.flatMap((fetch) => fromChannel(options.expected, fetch)),
    Effect.result,
  );
  if (remote._tag === "Failure" && remote.failure.kind === "denied") {
    yield* Effect.logInfo("no add-on: this person has no access to it", {
      detail: remote.failure.detail,
    });
    // Code for a person who has lost access does not stay on their disk.
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(options.cacheDir, { recursive: true }).pipe(Effect.ignore);
    return Option.none<{ readonly addon: VerifiedAddon; readonly source: AddonSource }>();
  }
  if (remote._tag === "Success" && Option.isSome(remote.success)) {
    const addon = remote.success.value;
    yield* writeCache(options.cacheDir, addon).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the add-on could not be cached; it runs from memory", { cause }),
      ),
    );
    return Option.some({ addon, source: "channel" as AddonSource });
  }
  if (remote._tag === "Failure") {
    yield* Effect.logInfo("the add-on channel gave nothing; trying the cached copy", {
      kind: remote.failure.kind,
      detail: remote.failure.detail,
    });
  }
  const cached = yield* fromCache(options.expected, options.cacheDir);
  return Option.map(cached, (addon) => ({ addon, source: "cache" as AddonSource }));
});

/**
 * Imports a module from `bytes` as they are: no file is read between verification and import.
 * The add-on build makes each module self-contained, so it has no relative imports to resolve.
 */
const importVerifiedModule = Effect.fn("AddonLoader.importVerifiedModule")(function* (
  bytes: Uint8Array,
) {
  return yield* Effect.tryPromise({
    try: () =>
      import(
        /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(bytes).toString("base64")}`
      ) as Promise<Record<string, unknown>>,
    catch: (cause) => new AddonImportError({ cause }),
  });
});

/** Imports the verified server module and installs it; false when it does not run. */
const activateAddon = Effect.fn("AddonLoader.activate")(function* (addon: VerifiedAddon) {
  const host = yield* ServerExtensionHost.ServerExtensionHost;
  const serverModule = addon.files.get("server.js");
  if (serverModule === undefined) return false;
  publishServerHostModules();
  const imported = yield* importVerifiedModule(serverModule).pipe(Effect.result);
  if (imported._tag === "Failure") {
    yield* Effect.logError("the add-on's server module failed to load", {
      cause: String(imported.failure.cause),
    });
    return false;
  }
  const contracts = imported.success.extensionContracts as ExtensionContracts | undefined;
  const register = imported.success.registerServerExtension as RegisterServerExtension | undefined;
  if (
    typeof register !== "function" ||
    contracts === undefined ||
    contracts === null ||
    contracts.id !== addon.manifest.id
  ) {
    yield* Effect.logError("the add-on's server module does not export the extension", {
      extension: addon.manifest.id,
    });
    return false;
  }
  return yield* host.install(contracts, register);
});

export interface RunningAddon {
  readonly manifest: AddonManifest;
  readonly source: AddonSource;
  readonly webJs: Uint8Array;
  readonly webCss: Uint8Array;
}

export class AddonLoader extends Context.Service<
  AddonLoader,
  {
    /** The add-on running in this server, once it does. */
    readonly running: Effect.Effect<Option.Option<RunningAddon>>;
    /** Completes when this start's load has finished, whatever its outcome. */
    readonly settled: Effect.Effect<void>;
  }
>()("t3/extensions/addon/AddonLoader") {}

const platformOf = (platform: NodeJS.Platform) =>
  platform === "darwin" ? "mac" : platform === "linux" ? "linux" : undefined;
const archOf = (arch: NodeJS.Architecture) =>
  arch === "arm64" || arch === "x64" ? arch : undefined;

/** The private channel, through a Work feed token from TruSphere. */
const liveChannel = Effect.fn("AddonLoader.channel")(function* (truhubVersion: string) {
  const tokens = yield* WorkUpdateToken.WorkUpdateToken;
  const http = yield* HttpClient.HttpClient;
  const platform = platformOf(yield* HostProcess.Platform);
  const arch = archOf(yield* HostProcess.Architecture);
  if (platform === undefined || arch === undefined) {
    return yield* new AddonFetchFailure({ kind: "denied", detail: "unsupported platform" });
  }
  const grant = yield* tokens.issue({ platform, arch, currentVersion: truhubVersion });
  if (grant._tag === "Refused") {
    return yield* new AddonFetchFailure({
      kind: grant.problem === "error" ? "offline" : "denied",
      detail: grant.problem,
    });
  }
  // Redirects are followed by hand: the token goes to TruSphere only, never the storage host.
  const get = Effect.fn("AddonLoader.get")(function* (url: string, token?: string) {
    return yield* http
      .execute(
        token === undefined
          ? HttpClientRequest.get(url)
          : HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token)),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(
          (cause) => new AddonFetchFailure({ kind: "offline", detail: "request failed", cause }),
        ),
      );
  });
  const read = Effect.fn("AddonLoader.read")(function* (
    response: HttpClientResponse.HttpClientResponse,
    file: string,
  ) {
    if (response.status === 403) {
      return yield* new AddonFetchFailure({ kind: "denied", detail: "HTTP 403" });
    }
    if (response.status === 404) {
      return yield* new AddonFetchFailure({ kind: "not-published", detail: file });
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* new AddonFetchFailure({ kind: "offline", detail: `HTTP ${response.status}` });
    }
    const body = yield* response.arrayBuffer.pipe(
      Effect.mapError((cause) => new AddonFetchFailure({ kind: "offline", detail: "body", cause })),
    );
    if (body.byteLength > MAX_FILE_BYTES) {
      return yield* new AddonFetchFailure({ kind: "offline", detail: `${file} is too large` });
    }
    return new Uint8Array(body);
  });
  const fetch: AddonFetch = Effect.fn("AddonLoader.fetch")(function* (file: string) {
    const first = yield* get(addonFileUrl(grant.feedUrl, truhubVersion, file), grant.token);
    if (first.status < 300 || first.status >= 400) return yield* read(first, file);
    const location = first.headers.location;
    if (location === undefined || !URL.canParse(location, grant.feedUrl)) {
      return yield* new AddonFetchFailure({ kind: "offline", detail: "bad redirect" });
    }
    const target = new URL(location, grant.feedUrl);
    if (target.protocol !== "https:" && target.origin !== new URL(grant.feedUrl).origin) {
      return yield* new AddonFetchFailure({ kind: "offline", detail: "insecure redirect" });
    }
    return yield* read(yield* get(target.href), file);
  });
  return fetch;
});

/** The loader for `expected`; `layer` passes this build's own. Exported for tests. */
export const makeLoader = Effect.fnUntraced(function* (expected: AddonExpectation) {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const running = yield* Ref.make(Option.none<RunningAddon>());
  const channelServices = yield* Effect.context<
    WorkUpdateToken.WorkUpdateToken | HttpClient.HttpClient
  >();
  const truhubVersion = expected.truhubVersion;
  const cacheDir = path.join(config.stateDir, "addons", expected.id, truhubVersion);

  const load = Effect.gen(function* () {
    if (isBuildExtension()) return;
    if (expected.publicKey === "") {
      yield* Effect.logDebug("this build has no add-on key; it runs without an add-on");
      return;
    }
    const resolved = yield* resolveAddon({
      expected,
      cacheDir,
      channel: liveChannel(truhubVersion).pipe(Effect.provideContext(channelServices)),
    });
    if (Option.isNone(resolved)) return;
    const { addon, source } = resolved.value;
    if (!(yield* activateAddon(addon))) return;
    yield* Ref.set(
      running,
      Option.some({
        manifest: addon.manifest,
        source,
        webJs: addon.files.get("web.js") ?? new Uint8Array(),
        webCss: addon.files.get("web.css") ?? new Uint8Array(),
      }),
    );
    yield* Effect.logInfo("the add-on is running", {
      extension: addon.manifest.id,
      addonVersion: addon.manifest.addonVersion,
      source,
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("the add-on could not be loaded; running without it", { cause }),
    ),
  );
  const fiber = yield* Effect.forkScoped(load);
  return AddonLoader.of({
    running: Ref.get(running),
    settled: Fiber.await(fiber).pipe(Effect.asVoid),
  });
});

/** The loader, started with the server, for this build's add-on. */
export const layer = Layer.effect(
  AddonLoader,
  makeLoader({
    id: ADDON_ID,
    truhubVersion: packageJson.version,
    apiVersion: EXTENSION_API_VERSION,
    publicKey: BUILD_ADDON_PUBLIC_KEY,
  }),
);

const NO_STORE = { "cache-control": "no-store" };
const WEB_FILES = {
  "web.js": "text/javascript; charset=utf-8",
  "web.css": "text/css; charset=utf-8",
} as const;

const serveWebFile = Effect.fn("AddonLoader.serveWebFile")(function* (
  loader: AddonLoader["Service"],
  file: keyof typeof WEB_FILES,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) {
    return HttpServerResponse.jsonUnsafe(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }
  if (!session.value.scopes.includes(AuthOrchestrationReadScope)) {
    return HttpServerResponse.jsonUnsafe(
      { error: "scope_required" },
      { status: 403, headers: NO_STORE },
    );
  }
  const addon = yield* loader.running;
  if (Option.isNone(addon)) {
    return HttpServerResponse.jsonUnsafe({ error: "no_addon" }, { status: 404, headers: NO_STORE });
  }
  // The bytes verified when the add-on was installed, never a re-read of the cache.
  return HttpServerResponse.uint8Array(file === "web.js" ? addon.value.webJs : addon.value.webCss, {
    contentType: WEB_FILES[file],
    headers: {
      ...NO_STORE,
      "x-content-type-options": "nosniff",
      "x-truhub-addon-version": addon.value.manifest.addonVersion,
    },
  });
});

/** Serves the running add-on's verified web files to this server's own signed-in clients. */
export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const loader = yield* AddonLoader;
    return Layer.mergeAll(
      HttpRouter.add("GET", `${ADDON_WEB_ROUTE_PREFIX}web.js`, serveWebFile(loader, "web.js")),
      HttpRouter.add("GET", `${ADDON_WEB_ROUTE_PREFIX}web.css`, serveWebFile(loader, "web.css")),
    );
  }),
);
