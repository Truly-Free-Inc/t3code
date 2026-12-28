import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { buildCatalog } from "./OpenUiIndex.ts";
import { OPEN_UI_BRANCH, OPEN_UI_REPOSITORY, OpenUiCatalog, OpenUiError } from "./OpenUiTypes.ts";
import { isoDay } from "./OpenUiFormat.ts";
import { rawUrl } from "./OpenUiUrls.ts";

const CATALOG_FILE = "catalog.json";
const GUIDES_DIRECTORY = "guides";
// The shots index alone is about 17 MB.
const INDEX_TIMEOUT = Duration.seconds(120);
const GUIDE_TIMEOUT = Duration.seconds(20);
const REVISION_TIMEOUT = Duration.seconds(15);
/** How long a tool call waits for a download it started before it says to call again. */
const FIRST_USE_WAIT = Duration.seconds(20);
const MAX_GUIDE_BYTES = 256 * 1024;
const GUIDE_PATH = /^guides\/(?:references|apps)\/[A-Za-z0-9._-]+\/DESIGN\.md$/;
const COMMIT = /^[0-9a-f]{40}$/;

const INDEX_FILES = {
  shots: "library/index/shots.json",
  appsites: "library/index/appsites.json",
  motion: "library/index/motion.json",
  apps: "library/index/apps.json",
  guides: "guides/index.json",
} as const;

export interface OpenUiStatus {
  /** Absent until a catalog has been downloaded. */
  readonly catalog: OpenUiCatalog | undefined;
  readonly guidesCached: number;
  readonly refreshing: boolean;
}

/**
 * The Open UI reference (github.com/21ar/open-ui), fetched from GitHub and kept on disk. It has no
 * licence, so nothing of it ships with the app: the first tool call that needs it, or a refresh,
 * downloads the index files and the server owns that download, so a caller that stops waiting
 * never wastes it. Nothing is fetched when the server starts.
 */
export class OpenUiCatalogService extends Context.Service<
  OpenUiCatalogService,
  {
    /** What is cached and whether a download is running. Reads no network. */
    readonly status: Effect.Effect<OpenUiStatus>;
    /** The cached catalog, downloading it first when there is none. */
    readonly catalog: Effect.Effect<OpenUiCatalog, OpenUiError>;
    /** Downloads a fresh catalog, keeping the cached one if that fails. */
    readonly refresh: (wait: Duration.Input) => Effect.Effect<OpenUiCatalog, OpenUiError>;
    /** The DESIGN.md at `path` of the cached revision, fetched once and kept. */
    readonly guide: (path: string) => Effect.Effect<string, OpenUiError>;
  }
>()("t3/openUi/OpenUiCatalogService") {}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeCatalog = Schema.decodeUnknownOption(Schema.fromJsonString(OpenUiCatalog));
const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(OpenUiCatalog));

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const config = yield* ServerConfig.ServerConfig;
  const serviceScope = yield* Effect.scope;
  const root = path.join(config.stateDir, "open-ui");
  const catalogFile = path.join(root, CATALOG_FILE);

  let memory: OpenUiCatalog | undefined;
  let diskChecked = false;
  let inflight: Deferred.Deferred<OpenUiCatalog, OpenUiError> | undefined;

  const unavailable = (message: string) => new OpenUiError({ reason: "unavailable", message });

  const readDisk = Effect.gen(function* () {
    if (memory !== undefined || diskChecked) return memory;
    diskChecked = true;
    const raw = yield* fs.readFileString(catalogFile).pipe(Effect.option);
    if (Option.isNone(raw)) return undefined;
    const decoded = decodeCatalog(raw.value);
    memory = Option.getOrUndefined(decoded);
    return memory;
  });

  /** A write another reader never sees half done: a temp file in the same directory, renamed. */
  const writeAtomic = Effect.fn("OpenUi.writeAtomic")(function* (target: string, data: string) {
    yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
    const temp = yield* fs.makeTempFile({ directory: path.dirname(target), prefix: ".tmp-" });
    yield* fs.writeFileString(temp, data, { mode: 0o600 }).pipe(
      Effect.flatMap(() => fs.rename(temp, target)),
      Effect.tapError(() => fs.remove(temp, { force: true }).pipe(Effect.ignore)),
    );
  });

  const getText = (url: string, timeout: Duration.Input, headers?: Record<string, string>) =>
    http.execute(HttpClientRequest.get(url, headers === undefined ? {} : { headers })).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.timeout(timeout),
    );

  const resolveRevision = getText(
    `https://api.github.com/repos/${OPEN_UI_REPOSITORY}/commits/${OPEN_UI_BRANCH}`,
    REVISION_TIMEOUT,
    { accept: "application/vnd.github.sha" },
  ).pipe(
    Effect.map((sha) => sha.trim()),
    // Unpinned links still work; a pinned revision is only better.
    Effect.map((sha) => (COMMIT.test(sha) ? sha : OPEN_UI_BRANCH)),
    Effect.orElseSucceed(() => OPEN_UI_BRANCH),
  );

  const download = Effect.gen(function* () {
    const revision = yield* resolveRevision;
    const fetched = yield* Effect.forEach(
      Object.values(INDEX_FILES),
      (file) => getText(rawUrl(revision, file), INDEX_TIMEOUT).pipe(Effect.flatMap(decodeJson)),
      { concurrency: 3 },
    );
    const keys = Object.keys(INDEX_FILES) as ReadonlyArray<keyof typeof INDEX_FILES>;
    const raw = Object.fromEntries(keys.map((key, index) => [key, fetched[index]])) as Record<
      keyof typeof INDEX_FILES,
      unknown
    >;
    const now = yield* Clock.currentTimeMillis;
    const catalog = buildCatalog(raw, { revision, fetchedAt: now });
    if (catalog.entries.length === 0) {
      return yield* unavailable("The downloaded index files held no entries.");
    }
    yield* writeAtomic(catalogFile, yield* encodeCatalog(catalog));
    // Guides of an older revision are never read again.
    const guides = path.join(root, GUIDES_DIRECTORY);
    const kept = path.join(guides, revision);
    const stale = yield* fs.readDirectory(guides).pipe(Effect.orElseSucceed(() => []));
    yield* Effect.forEach(
      stale.filter((name) => path.join(guides, name) !== kept),
      (name) => fs.remove(path.join(guides, name), { recursive: true, force: true }),
      { discard: true },
    ).pipe(Effect.ignore);
    return catalog;
  });

  const offline = (cached: OpenUiCatalog | undefined) =>
    new OpenUiError({
      reason: "offline",
      message:
        cached === undefined
          ? "Couldn't download the Open UI catalog from GitHub. Check the server's connection and call openui_refresh_catalog."
          : `Couldn't refresh the Open UI catalog from GitHub; still using the copy fetched ${isoDay(cached.fetchedAt)}.`,
    });

  /** Starts the one download there is, in a fiber the service owns. */
  const start = Effect.gen(function* () {
    if (inflight !== undefined) return inflight;
    const done = yield* Deferred.make<OpenUiCatalog, OpenUiError>();
    inflight = done;
    yield* download.pipe(
      Effect.tap((catalog) =>
        Effect.sync(() => {
          memory = catalog;
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Open UI catalog download failed", { cause }).pipe(
          Effect.flatMap(() => Effect.fail(offline(memory))),
        ),
      ),
      // The marker goes first: a caller arriving after the result must start a new download, not
      // join this finished one. An interrupted download completes the waiters too.
      Effect.onExit((exit) =>
        Effect.sync(() => {
          inflight = undefined;
        }).pipe(Effect.andThen(Deferred.done(done, exit))),
      ),
      Effect.forkIn(serviceScope),
    );
    return done;
  });

  const waitFor = (
    done: Deferred.Deferred<OpenUiCatalog, OpenUiError>,
    wait: Duration.Input,
  ): Effect.Effect<OpenUiCatalog, OpenUiError> =>
    Deferred.await(done).pipe(
      Effect.timeoutOption(wait),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new OpenUiError({
                reason: "downloading",
                message:
                  "The Open UI catalog is still downloading (about 20 MB, once). Call again in a minute; the download continues meanwhile.",
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const refresh = Effect.fn("OpenUi.refresh")(function* (wait: Duration.Input) {
    yield* readDisk;
    return yield* start.pipe(Effect.flatMap((done) => waitFor(done, wait)));
  });

  const catalog = Effect.gen(function* () {
    const cached = yield* readDisk;
    if (cached !== undefined) return cached;
    return yield* start.pipe(Effect.flatMap((done) => waitFor(done, FIRST_USE_WAIT)));
  });

  const countGuides = Effect.fn("OpenUi.countGuides")(function* (revision: string) {
    const directory = path.join(root, GUIDES_DIRECTORY, revision);
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    return names.filter((name) => name.endsWith(".md")).length;
  });

  const status = Effect.gen(function* () {
    const cached = yield* readDisk;
    return {
      catalog: cached,
      guidesCached: cached === undefined ? 0 : yield* countGuides(cached.revision),
      refreshing: inflight !== undefined,
    } satisfies OpenUiStatus;
  });

  const guide = Effect.fn("OpenUi.guide")(function* (guidePath: string) {
    if (!GUIDE_PATH.test(guidePath)) {
      return yield* new OpenUiError({
        reason: "invalid-input",
        message: "That is not an Open UI guide path. Use a code or app from the search tools.",
      });
    }
    const current = yield* catalog;
    const directory = path.join(root, GUIDES_DIRECTORY, current.revision);
    const file = path.join(directory, guidePath.slice("guides/".length).replaceAll("/", "__"));
    const cached = yield* fs.readFileString(file).pipe(Effect.option);
    if (Option.isSome(cached)) return cached.value;
    const body = yield* getText(rawUrl(current.revision, guidePath), GUIDE_TIMEOUT).pipe(
      Effect.mapError(() => offline(current)),
    );
    if (body.length > MAX_GUIDE_BYTES) {
      return yield* unavailable("That guide is larger than expected, so it was not kept.");
    }
    yield* writeAtomic(file, body).pipe(Effect.ignore);
    return body;
  });

  return OpenUiCatalogService.of({ status, catalog, refresh, guide });
});

export const layer = Layer.effect(OpenUiCatalogService, make);
