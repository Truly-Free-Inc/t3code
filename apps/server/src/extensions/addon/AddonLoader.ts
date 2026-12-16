/**
 * AddonLoader - downloads, verifies, caches and installs the runtime add-on, and turns it off when
 * its person loses access. Nothing here ever fails the server. See docs/internals/19_runtime-addon.md.
 * @module AddonLoader
 */
import {
  ADDON_FILES,
  ADDON_MANIFEST_FILE,
  ADDON_SIGNATURE_FILE,
  ADDON_WEB_FILES,
  ADDON_WEB_ROUTE_PREFIX,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  addonFileHash,
  addonFileUrl,
  type AddonExpectation,
  type AddonManifest,
  type AddonWebFile,
  isBuildExtension,
  verifyAddonFiles,
  verifyAddonManifest,
} from "@t3tools/contracts";
import { EXTENSION_API_VERSION, type ExtensionContracts } from "@t3tools/extension-api";
import type { RegisterServerExtension } from "@t3tools/extension-api/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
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
import * as KevBinding from "../../bots/KevBinding.ts";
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

/** The most bytes each file may have, downloaded or cached. */
const addonFileCap = (file: string): number =>
  file === ADDON_MANIFEST_FILE
    ? 64 * 1024
    : file === ADDON_SIGNATURE_FILE
      ? 1024
      : 32 * 1024 * 1024;

/** One deadline for a whole download: the token, every file's headers and body. */
const DOWNLOAD_DEADLINE = Duration.minutes(3);
/** Access is checked again this often, and whenever the bound account changes. */
const RECHECK_EVERY = Duration.hours(6);
const BINDING_POLL = Duration.minutes(1);

/**
 * Why the channel gave no add-on. Only `denied` is TruSphere saying no, and only it removes the
 * cached copy; `unbound` loads nothing from the cache; `offline` and `not-published` fall back to it.
 */
export class AddonFetchFailure extends Schema.TaggedError<AddonFetchFailure>()(
  "AddonFetchFailure",
  {
    kind: Schema.Literals(["offline", "denied", "not-published", "unbound"]),
    /** Safe to log: a status or code, never a token or body. */
    detail: Schema.String,
    status: Schema.optional(Schema.Number),
    /** Who answered: TruSphere itself, or the storage host its redirect named. */
    origin: Schema.optional(Schema.Literals(["trusphere", "storage"])),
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
  /** Lowercase hex SHA-256 of `manifestBytes`: the add-on generation's identity. */
  readonly manifestSha256: string;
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
  const manifestSha256 = yield* Effect.promise(() => addonFileHash(manifestBytes));
  return {
    ok: true as const,
    addon: {
      manifest: checked.manifest,
      manifestBytes,
      manifestSha256,
      signature,
      files,
    } satisfies VerifiedAddon,
  };
});

// ── Replay floor ────────────────────────────────────────────────────────────────────────────────

const compareIdentifiers = (left: string, right: string) => {
  const numeric = /^\d+$/u;
  if (numeric.test(left) && numeric.test(right)) return Number(left) - Number(right);
  if (numeric.test(left)) return -1;
  if (numeric.test(right)) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Orders add-on versions by semver, then by build metadata (`0.4.0+2` follows `0.4.0+1`), since
 * add-ons for one app version usually differ only there.
 */
export const compareAddonVersions = (left: string, right: string): number => {
  const bySemver = compareSemverVersions(left, right);
  if (bySemver !== 0) return Math.sign(bySemver);
  const leftBuild = left.split("+")[1]?.split(".") ?? [];
  const rightBuild = right.split("+")[1]?.split(".") ?? [];
  for (let index = 0; index < Math.max(leftBuild.length, rightBuild.length); index += 1) {
    const l = leftBuild[index];
    const r = rightBuild[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const order = compareIdentifiers(l, r);
    if (order !== 0) return Math.sign(order);
  }
  return 0;
};

const AcceptedAddon = Schema.Struct({ addonVersion: Schema.String, manifestSha256: Schema.String });
type AcceptedAddon = typeof AcceptedAddon.Type;

/**
 * Kept beside the cache, never inside a replaceable generation: the highest add-on accepted per app
 * version (the replay floor), and the bound account the cache was last authorized for.
 */
const AddonState = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  accepted: Schema.Record(Schema.String, AcceptedAddon),
});
type AddonState = typeof AddonState.Type;
const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(AddonState));
const encodeState = Schema.encodeSync(Schema.fromJsonString(AddonState));
const EMPTY_STATE: AddonState = { accepted: {} };

/** Why `addon` may not replace the floor: an older version, or other bytes at the same version. */
const floorRefusal = (
  floor: AcceptedAddon | undefined,
  addon: Pick<VerifiedAddon, "manifest" | "manifestSha256">,
): string | null => {
  if (floor === undefined) return null;
  const order = compareAddonVersions(addon.manifest.addonVersion, floor.addonVersion);
  if (order < 0) return `downgrade from ${floor.addonVersion}`;
  if (order === 0 && addon.manifestSha256 !== floor.manifestSha256) {
    return `another manifest for ${floor.addonVersion}`;
  }
  return null;
};

// ── Cache: <root>/<truhubVersion>/<manifestSha256>/ generations, named by <root>/<version>/current ─

const CACHE_FILES = new Set<string>([...ADDON_FILES, ADDON_MANIFEST_FILE, ADDON_SIGNATURE_FILE]);
const POINTER_FILE = "current";
const STATE_FILE = "state.json";
const SHA256_HEX = /^[0-9a-f]{64}$/u;

const cacheFailure = (detail: string, cause?: unknown) =>
  new AddonFetchFailure({ kind: "not-published", detail: `cache: ${detail}`, cause });

/** Reads a cached file only if it is a regular file (not a link) within its cap. */
const readRegularFile = Effect.fn("AddonLoader.readRegularFile")(function* (
  file: string,
  cap: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.lstat(file).pipe(Effect.mapError((cause) => cacheFailure(file, cause)));
  if (info.type !== "File") return yield* cacheFailure(`${file} is not a regular file`);
  if (Number(info.size) > cap) return yield* cacheFailure(`${file} is too large`);
  const bytes = yield* fs
    .readFile(file)
    .pipe(Effect.mapError((cause) => cacheFailure(file, cause)));
  if (bytes.byteLength > cap) return yield* cacheFailure(`${file} is too large`);
  return bytes;
});

/** The generation `<version dir>/current` names, if it is a well-formed pointer. */
const readPointer = Effect.fn("AddonLoader.readPointer")(function* (versionDir: string) {
  const path = yield* Path.Path;
  const bytes = yield* readRegularFile(path.join(versionDir, POINTER_FILE), 128).pipe(
    Effect.option,
  );
  if (Option.isNone(bytes)) return Option.none<string>();
  const digest = new TextDecoder().decode(bytes.value).trim();
  return SHA256_HEX.test(digest) ? Option.some(digest) : Option.none<string>();
});

/** The cached add-on for this version, verified again; None when absent or refused. */
const fromCache = Effect.fn("AddonLoader.fromCache")(function* (
  expected: AddonExpectation,
  versionDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refused = (reason: string, detail: string) =>
    Effect.logError("the cached add-on was refused", { reason, detail }).pipe(
      Effect.as(Option.none<VerifiedAddon>()),
    );
  const digest = yield* readPointer(versionDir);
  if (Option.isNone(digest)) return Option.none<VerifiedAddon>();
  const dir = path.join(versionDir, digest.value);
  const dirInfo = yield* fs.lstat(dir).pipe(Effect.option);
  if (Option.isNone(dirInfo) || dirInfo.value.type !== "Directory") {
    return yield* refused("not-a-directory", digest.value);
  }
  const entries = yield* fs.readDirectory(dir).pipe(Effect.option);
  if (Option.isNone(entries)) return Option.none<VerifiedAddon>();
  const unexpected = entries.value.filter((name) => !CACHE_FILES.has(name));
  if (unexpected.length > 0) return yield* refused("extra-file", unexpected.join(", "));
  const read = (name: string) =>
    readRegularFile(path.join(dir, name), addonFileCap(name)).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
    );
  const result = yield* Effect.gen(function* () {
    return yield* verify(
      expected,
      yield* read(ADDON_MANIFEST_FILE),
      yield* read(ADDON_SIGNATURE_FILE),
      read,
    );
  }).pipe(Effect.result);
  if (result._tag === "Failure") return yield* refused("unreadable", result.failure.detail);
  if (!result.success.ok) return yield* refused(result.success.reason, result.success.detail);
  if (result.success.addon.manifestSha256 !== digest.value) {
    return yield* refused("wrong-digest", digest.value);
  }
  return Option.some(result.success.addon);
});

/** Writes `bytes` to `file` all at once: a reader sees the old content or the new. */
const writeAtomically = Effect.fn("AddonLoader.writeAtomically")(function* (
  file: string,
  bytes: Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const staging = yield* fs.makeTempDirectory({
    directory: path.dirname(file),
    prefix: `.${path.basename(file)}-`,
  });
  const temp = path.join(staging, path.basename(file));
  yield* fs.writeFile(temp, bytes);
  yield* fs
    .rename(temp, file)
    .pipe(Effect.ensuring(fs.remove(staging, { recursive: true }).pipe(Effect.ignore)));
});

/**
 * Adds `addon` as an immutable generation and points the version at it. A crash at any step leaves
 * the previous pointer, and its generation, intact.
 */
const writeGeneration = Effect.fn("AddonLoader.writeGeneration")(function* (
  versionDir: string,
  addon: VerifiedAddon,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(versionDir, { recursive: true });
  const generation = path.join(versionDir, addon.manifestSha256);
  const staging = yield* fs.makeTempDirectory({ directory: versionDir, prefix: ".staging-" });
  yield* fs.writeFile(path.join(staging, ADDON_MANIFEST_FILE), addon.manifestBytes);
  yield* fs.writeFile(path.join(staging, ADDON_SIGNATURE_FILE), addon.signature);
  for (const [name, bytes] of addon.files) yield* fs.writeFile(path.join(staging, name), bytes);
  // Same digest, same verified bytes: whatever is there was a copy that may have been changed.
  yield* fs.remove(generation, { recursive: true }).pipe(Effect.ignore);
  yield* fs.rename(staging, generation);
  yield* writeAtomically(
    path.join(versionDir, POINTER_FILE),
    new TextEncoder().encode(`${addon.manifestSha256}\n`),
  );
  yield* pruneVersion(versionDir);
});

/** Removes staging left by a crash and every generation the pointer does not name. */
const pruneVersion = Effect.fn("AddonLoader.pruneVersion")(function* (versionDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const current = yield* readPointer(versionDir);
  const entries = yield* fs
    .readDirectory(versionDir)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const name of entries) {
    if (name === POINTER_FILE || (Option.isSome(current) && name === current.value)) continue;
    yield* fs.remove(path.join(versionDir, name), { recursive: true }).pipe(Effect.ignore);
  }
});

const readState = Effect.fn("AddonLoader.readState")(function* (root: string) {
  const path = yield* Path.Path;
  const bytes = yield* readRegularFile(path.join(root, STATE_FILE), 64 * 1024).pipe(Effect.option);
  if (Option.isNone(bytes)) return EMPTY_STATE;
  return Option.getOrElse(decodeState(new TextDecoder().decode(bytes.value)), () => EMPTY_STATE);
});

const writeState = Effect.fn("AddonLoader.writeState")(function* (root: string, state: AddonState) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(root, { recursive: true });
  yield* writeAtomically(path.join(root, STATE_FILE), new TextEncoder().encode(encodeState(state)));
});

/**
 * Access refused: every app version's cached add-on goes, and the cache is no longer authorized for
 * any account. The replay floor stays, so a later grant cannot be served an older add-on.
 */
const purgeCache = Effect.fn("AddonLoader.purgeCache")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = yield* readState(root);
  const entries = yield* fs
    .readDirectory(root)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const name of entries) {
    if (name === STATE_FILE) continue;
    yield* fs.remove(path.join(root, name), { recursive: true }).pipe(Effect.ignore);
  }
  if (entries.includes(STATE_FILE)) yield* writeState(root, { accepted: state.accepted });
});

/** Startup tidying: what a crash or an older layout left beside each version's generation. */
const pruneCache = Effect.fn("AddonLoader.pruneCache")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs
    .readDirectory(root)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const name of entries) {
    if (name === STATE_FILE) continue;
    const entry = path.join(root, name);
    const info = yield* fs.lstat(entry).pipe(Effect.option);
    if (Option.isSome(info) && info.value.type === "Directory" && !name.startsWith(".")) {
      yield* pruneVersion(entry);
    } else {
      yield* fs.remove(entry, { recursive: true }).pipe(Effect.ignore);
    }
  }
});

// ── Resolution ──────────────────────────────────────────────────────────────────────────────────

export type AddonSource = "channel" | "cache";

export type AddonResolution =
  | { readonly _tag: "Loaded"; readonly addon: VerifiedAddon; readonly source: AddonSource }
  /** TruSphere refused this person: nothing loads and the cache is gone. */
  | { readonly _tag: "Denied" }
  /** No bound account, or not the one the cache was authorized for: nothing loads. */
  | { readonly _tag: "Unbound" }
  /** No valid copy, from the channel or the cache. */
  | { readonly _tag: "None" };

/**
 * The verified add-on for this version: the channel's when it serves a valid one that is not older
 * than the last accepted (cached for next time), else the cache's, for the same account only.
 */
export const resolveAddon = Effect.fn("AddonLoader.resolve")(function* (options: {
  readonly expected: AddonExpectation;
  /** `<state dir>/addons/<id>`. */
  readonly root: string;
  /** The bound account's fingerprint now; None without a binding. */
  readonly account: Option.Option<string>;
  readonly channel: Effect.Effect<AddonFetch, AddonFetchFailure>;
}) {
  const path = yield* Path.Path;
  const version = options.expected.truhubVersion;
  const versionDir = path.join(options.root, version);
  if (Option.isNone(options.account)) {
    yield* Effect.logInfo("no add-on: this server is not bound to a TruSphere account");
    return { _tag: "Unbound" } as const;
  }
  const account = options.account.value;
  const remote = yield* options.channel.pipe(
    Effect.flatMap((fetch) =>
      Effect.gen(function* () {
        const manifestBytes = yield* fetch(ADDON_MANIFEST_FILE);
        const signature = yield* fetch(ADDON_SIGNATURE_FILE);
        return yield* verify(options.expected, manifestBytes, signature, fetch);
      }),
    ),
    Effect.timeoutOrElse({
      duration: DOWNLOAD_DEADLINE,
      orElse: () => Effect.fail(new AddonFetchFailure({ kind: "offline", detail: "deadline" })),
    }),
    Effect.result,
  );
  if (remote._tag === "Failure") {
    const { kind, detail, status, origin } = remote.failure;
    if (kind === "denied") {
      yield* Effect.logInfo("no add-on: this person has no access to it", { detail, status });
      // Code for a person who has lost access does not stay on their disk.
      yield* purgeCache(options.root);
      return { _tag: "Denied" } as const;
    }
    if (kind === "unbound") {
      yield* Effect.logInfo("no add-on: TruSphere does not know this server's account", { detail });
      return { _tag: "Unbound" } as const;
    }
    yield* Effect.logInfo("the add-on channel gave nothing; trying the cached copy", {
      kind,
      detail,
      status,
      origin,
    });
  }
  const state = yield* readState(options.root);
  const floor = state.accepted[version];
  if (remote._tag === "Success") {
    if (!remote.success.ok) {
      yield* Effect.logError("the channel's add-on was refused", {
        reason: remote.success.reason,
        detail: remote.success.detail,
      });
    } else {
      const addon = remote.success.addon;
      const refusal = floorRefusal(floor, addon);
      if (refusal !== null) {
        yield* Effect.logError("the channel's add-on was refused", {
          reason: "replay",
          detail: refusal,
        });
      } else {
        yield* writeGeneration(versionDir, addon).pipe(
          Effect.andThen(
            writeState(options.root, {
              account,
              accepted: {
                ...state.accepted,
                [version]: {
                  addonVersion: addon.manifest.addonVersion,
                  manifestSha256: addon.manifestSha256,
                },
              },
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("the add-on could not be cached; it runs from memory", { cause }),
          ),
        );
        return { _tag: "Loaded", addon, source: "channel" } as const;
      }
    }
  }
  if (state.account !== undefined && state.account !== account) {
    yield* Effect.logInfo("the cached add-on was authorized for another account; not loading it");
    return { _tag: "Unbound" } as const;
  }
  const cached =
    state.account === undefined
      ? Option.none<VerifiedAddon>()
      : yield* fromCache(options.expected, versionDir);
  if (Option.isNone(cached)) return { _tag: "None" } as const;
  const refusal = floorRefusal(floor, cached.value);
  if (refusal !== null) {
    yield* Effect.logError("the cached add-on was refused", { reason: "replay", detail: refusal });
    return { _tag: "None" } as const;
  }
  return {
    _tag: "Loaded",
    addon: cached.value,
    source: "cache",
  } as const;
});

// ── The private channel ─────────────────────────────────────────────────────────────────────────

const platformOf = (platform: NodeJS.Platform): "mac" | "linux" | undefined =>
  platform === "darwin" ? "mac" : platform === "linux" ? "linux" : undefined;
const archOf = (arch: NodeJS.Architecture): "arm64" | "x64" | undefined =>
  arch === "arm64" || arch === "x64" ? arch : undefined;

/** Reads at most `cap` bytes of `response`; past that the request is aborted. */
const readCapped = Effect.fn("AddonLoader.readCapped")(function* (
  response: HttpClientResponse.HttpClientResponse,
  file: string,
  origin: "trusphere" | "storage",
) {
  const cap = addonFileCap(file);
  const tooLarge = new AddonFetchFailure({
    kind: "offline",
    detail: `${file} is too large`,
    origin,
  });
  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > cap) return yield* tooLarge;
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  yield* response.stream.pipe(
    Stream.mapError(
      (cause) => new AddonFetchFailure({ kind: "offline", detail: `${file} body`, origin, cause }),
    ),
    Stream.runForEach((chunk) => {
      size += chunk.byteLength;
      if (size > cap) return Effect.fail(tooLarge);
      chunks.push(chunk);
      return Effect.void;
    }),
  );
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
});

/**
 * What a non-success answer means, as the desktop's Work feed reads it (DesktopWorkUpdateFeed):
 * from TruSphere, 403 is a refusal, 401 a stale token and 404 nothing published; any failure from
 * the storage host its redirect named is an outage, never a refusal.
 */
const feedStatusKind = (
  status: number,
  origin: "trusphere" | "storage",
): "denied" | "stale-token" | "not-published" | "offline" => {
  if (origin === "storage") return "offline";
  if (status === 403) return "denied";
  if (status === 401) return "stale-token";
  if (status === 404) return "not-published";
  return "offline";
};

/** A grant from TruSphere, asked for again once when it answers 401. */
const issueGrant = Effect.fn("AddonLoader.issueGrant")(function* (truhubVersion: string) {
  const tokens = yield* WorkUpdateToken.WorkUpdateToken;
  const platform = platformOf(yield* HostProcess.Platform);
  const arch = archOf(yield* HostProcess.Architecture);
  if (platform === undefined || arch === undefined) {
    return yield* new AddonFetchFailure({ kind: "offline", detail: "unsupported platform" });
  }
  const request = { platform, arch, currentVersion: truhubVersion };
  let grant = yield* tokens.issue(request);
  if (grant._tag === "Refused" && grant.status === 401) grant = yield* tokens.issue(request);
  if (grant._tag === "Granted") return grant;
  const { problem, status } = grant;
  const kind =
    status === 403 || status === 401
      ? "denied"
      : problem === "not-connected"
        ? "unbound"
        : "offline";
  return yield* new AddonFetchFailure({
    kind,
    detail: `token: ${problem}`,
    origin: "trusphere",
    ...(status === undefined ? {} : { status }),
  });
});

/** The private channel, through a Work feed token from TruSphere. Exported for tests. */
export const liveChannel = Effect.fn("AddonLoader.channel")(function* (truhubVersion: string) {
  const http = yield* HttpClient.HttpClient;
  const services = yield* Effect.context<WorkUpdateToken.WorkUpdateToken>();
  let grant = yield* issueGrant(truhubVersion);
  let refreshed = false;
  // Redirects are followed by hand: the token goes to TruSphere only, never the storage host.
  const get = (url: string, origin: "trusphere" | "storage", token?: string) =>
    http
      .execute(
        token === undefined
          ? HttpClientRequest.get(url)
          : HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token)),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.mapError(
          (cause) =>
            new AddonFetchFailure({ kind: "offline", detail: "request failed", origin, cause }),
        ),
      );
  const failed = (status: number, origin: "trusphere" | "storage", file: string) => {
    const kind = feedStatusKind(status, origin);
    return new AddonFetchFailure({
      kind: kind === "stale-token" ? "denied" : kind,
      detail: `${file}: HTTP ${status}`,
      status,
      origin,
    });
  };
  const fetch: AddonFetch = Effect.fn("AddonLoader.fetch")(function* (file: string) {
    // The URL is built on the feed's origin, which WorkUpdateToken checked is TruSphere's own.
    const feedOrigin = new URL(grant.feedUrl).origin;
    const url = addonFileUrl(grant.feedUrl, truhubVersion, file);
    const first = yield* get(url, "trusphere", grant.token);
    if (first.status === 401 && !refreshed) {
      refreshed = true;
      grant = yield* issueGrant(truhubVersion).pipe(Effect.provideContext(services));
      return yield* fetch(file);
    }
    if (first.status >= 200 && first.status < 300)
      return yield* readCapped(first, file, "trusphere");
    if (first.status < 300 || first.status >= 400)
      return yield* failed(first.status, "trusphere", file);
    const location = first.headers.location;
    if (location === undefined || !URL.canParse(location, url)) {
      return yield* new AddonFetchFailure({
        kind: "offline",
        detail: "bad redirect",
        origin: "trusphere",
      });
    }
    const target = new URL(location, url);
    if (target.protocol !== "https:" && target.origin !== feedOrigin) {
      return yield* new AddonFetchFailure({
        kind: "offline",
        detail: "insecure redirect",
        origin: "storage",
      });
    }
    const second = yield* get(target.href, "storage");
    if (second.status >= 200 && second.status < 300)
      return yield* readCapped(second, file, "storage");
    return yield* failed(second.status, "storage", file);
  });
  return fetch;
});

// ── Activation ──────────────────────────────────────────────────────────────────────────────────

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
  return yield* host.install(contracts, register, {
    manifestSha256: addon.manifestSha256,
    truhubVersion: addon.manifest.truhubVersion,
  });
});

export interface RunningAddon {
  readonly manifest: AddonManifest;
  readonly source: AddonSource;
  /** The verified bytes the web fetches, by file; all from this one generation. */
  readonly webFiles: Readonly<Record<AddonWebFile, Uint8Array>>;
  readonly manifestSha256: string;
  /** False while its person has no confirmed access: the web route refuses its files. */
  readonly available: boolean;
}

export class AddonLoader extends Context.Service<
  AddonLoader,
  {
    /** The add-on running in this server, once it does. */
    readonly running: Effect.Effect<Option.Option<RunningAddon>>;
    /** Completes when this start's first load has finished, whatever its outcome. */
    readonly settled: Effect.Effect<void>;
    /** Checks access now and applies the answer; rechecks also run on their own. */
    readonly recheck: Effect.Effect<void>;
  }
>()("t3/extensions/addon/AddonLoader") {}

/** The loader for `expected`; `layer` passes this build's own. Exported for tests. */
export const makeLoader = Effect.fnUntraced(function* (expected: AddonExpectation) {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const binding = yield* KevBinding.KevBinding;
  const host = yield* ServerExtensionHost.ServerExtensionHost;
  const running = yield* Ref.make(Option.none<RunningAddon>());
  const services = yield* Effect.context<
    | WorkUpdateToken.WorkUpdateToken
    | HttpClient.HttpClient
    | FileSystem.FileSystem
    | Path.Path
    | ServerExtensionHost.ServerExtensionHost
  >();
  const root = path.join(config.stateDir, "addons", expected.id);
  // One writer at a time: a recheck never races the first load over the cache.
  const lock = yield* Semaphore.make(1);
  const lastCheck = yield* Ref.make<{
    readonly account: Option.Option<string>;
    readonly at: number;
  }>({ account: Option.none(), at: 0 });

  const setAvailable = Effect.fn("AddonLoader.setAvailable")(function* (available: boolean) {
    const current = yield* Ref.get(running);
    if (Option.isNone(current) || current.value.available === available) return;
    yield* host.setAvailable(available);
    yield* Ref.set(running, Option.some({ ...current.value, available }));
  });

  const check = lock
    .withPermit(
      Effect.gen(function* () {
        if (isBuildExtension()) return;
        if (expected.publicKey === "") {
          yield* Effect.logDebug("this build has no add-on key; it runs without an add-on");
          return;
        }
        const account = yield* binding.account;
        yield* Ref.set(lastCheck, { account, at: yield* Clock.currentTimeMillis });
        const resolution = yield* resolveAddon({
          expected,
          root,
          account,
          channel: liveChannel(expected.truhubVersion).pipe(Effect.provideContext(services)),
        });
        const current = yield* Ref.get(running);
        switch (resolution._tag) {
          case "Denied":
          case "Unbound":
            if (Option.isSome(current) && current.value.available) {
              yield* setAvailable(false);
              yield* Effect.logInfo("the add-on is off until its access is confirmed again");
            }
            return;
          case "None":
            return;
          case "Loaded":
            break;
        }
        const { addon, source } = resolution;
        if (Option.isSome(current)) {
          yield* setAvailable(true);
          if (current.value.manifestSha256 !== addon.manifestSha256) {
            yield* Effect.logInfo("a newer add-on is cached; it runs from the next start", {
              addonVersion: addon.manifest.addonVersion,
            });
          }
          return;
        }
        if (!(yield* activateAddon(addon))) return;
        const file = (name: string) => addon.files.get(name) ?? new Uint8Array();
        yield* Ref.set(
          running,
          Option.some({
            manifest: addon.manifest,
            source,
            manifestSha256: addon.manifestSha256,
            available: true,
            webFiles: {
              [ADDON_MANIFEST_FILE]: addon.manifestBytes,
              [ADDON_SIGNATURE_FILE]: addon.signature,
              "web.js": file("web.js"),
              "web.css": file("web.css"),
            },
          }),
        );
        yield* Effect.logInfo("the add-on is running", {
          extension: addon.manifest.id,
          addonVersion: addon.manifest.addonVersion,
          source,
        });
      }),
    )
    .pipe(
      Effect.provideContext(services),
      Effect.catchCause((cause) =>
        Effect.logError("the add-on could not be checked; nothing changed", { cause }),
      ),
    );

  const first = lock
    .withPermit(pruneCache(root).pipe(Effect.provideContext(services), Effect.ignore))
    .pipe(Effect.andThen(check));
  const fiber = yield* Effect.forkScoped(first);

  // Access is checked again every RECHECK_EVERY, and as soon as another account binds.
  const tick = Effect.gen(function* () {
    const previous = yield* Ref.get(lastCheck);
    const account = yield* binding.account;
    const now = yield* Clock.currentTimeMillis;
    const changed = Option.getOrNull(account) !== Option.getOrNull(previous.account);
    if (changed || now - previous.at >= Duration.toMillis(RECHECK_EVERY)) yield* check;
  });
  yield* Fiber.await(fiber).pipe(
    Effect.andThen(tick.pipe(Effect.repeat(Schedule.spaced(BINDING_POLL)))),
    Effect.forkScoped,
  );

  return AddonLoader.of({
    running: Ref.get(running),
    settled: Fiber.await(fiber).pipe(Effect.asVoid),
    recheck: check,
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

// ── The web route ───────────────────────────────────────────────────────────────────────────────

const NO_STORE = { "cache-control": "no-store" };
const CONTENT_TYPES: Readonly<Record<AddonWebFile, string>> = {
  [ADDON_MANIFEST_FILE]: "application/json",
  [ADDON_SIGNATURE_FILE]: "text/plain; charset=utf-8",
  "web.js": "text/javascript; charset=utf-8",
  "web.css": "text/css; charset=utf-8",
};
const isWebFile = (file: string): file is AddonWebFile =>
  (ADDON_WEB_FILES as ReadonlyArray<string>).includes(file);

/**
 * The add-on acts as the TruSphere person bound to this server, so only a session that could bind
 * that person itself gets its files: never a guest or a narrowed client.
 */
const REQUIRED_SCOPES = [AuthOrchestrationReadScope, AuthSettingsWriteScope] as const;

const serveWebFile = Effect.fn("AddonLoader.serveWebFile")(function* (
  loader: AddonLoader["Service"],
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
  if (!REQUIRED_SCOPES.every((scope) => session.value.scopes.includes(scope))) {
    return HttpServerResponse.jsonUnsafe(
      { error: "scope_required" },
      { status: 403, headers: NO_STORE },
    );
  }
  const params = yield* HttpRouter.params;
  const file = String(params.file ?? "");
  const addon = yield* loader.running;
  if (
    Option.isNone(addon) ||
    !addon.value.available ||
    params.digest !== addon.value.manifestSha256 ||
    !isWebFile(file)
  ) {
    return HttpServerResponse.jsonUnsafe({ error: "no_addon" }, { status: 404, headers: NO_STORE });
  }
  // The bytes verified when the add-on was installed, never a re-read of the cache.
  return HttpServerResponse.uint8Array(addon.value.webFiles[file], {
    contentType: CONTENT_TYPES[file],
    headers: {
      ...NO_STORE,
      "x-content-type-options": "nosniff",
      "x-truhub-addon-version": addon.value.manifest.addonVersion,
    },
  });
});

/** Serves the running add-on's verified web files to this server's own signed-in owner clients. */
export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const loader = yield* AddonLoader;
    return HttpRouter.add("GET", `${ADDON_WEB_ROUTE_PREFIX}:digest/:file`, serveWebFile(loader));
  }),
);
