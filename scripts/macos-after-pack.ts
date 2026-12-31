import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeModule from "node:module";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { setProgramId } from "./lib/mac-program-id.ts";

interface AfterPackContext {
  readonly appOutDir: string;
  readonly packager: { readonly appInfo: { readonly productFilename: string } };
}

const prepareServerCompileCache: (context: AfterPackContext) => Promise<void> =
  NodeModule.createRequire(import.meta.url)("./prepare-server-compile-cache.cjs");

// A fixed mtime keeps an unchanged loose asset's ZIP entry byte-identical across builds,
// so the Mac updater can reuse it instead of downloading it again.
// Seconds since the epoch, as `utimes` takes them.
const assetModifiedTime = Date.UTC(2000, 0, 1, 12) / 1000;

class UnpackedAssetsSymlinkError extends Schema.TaggedError<UnpackedAssetsSymlinkError>()(
  "UnpackedAssetsSymlinkError",
  { path: Schema.String },
) {
  override get message() {
    return `Unexpected symlink in unpacked client assets: ${this.path}`;
  }
}

class ServerCompileCacheError extends Schema.TaggedError<ServerCompileCacheError>()(
  "ServerCompileCacheError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Preparing the server compile cache failed";
  }
}

class ProgramIdError extends Schema.TaggedError<ProgramIdError>()("ProgramIdError", {
  bundle: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Giving ${this.bundle} its own program ID failed`;
  }
}

const pinUnpackedAssetTimes = Effect.fn("pinUnpackedAssetTimes")(function* (
  context: AfterPackContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const assets = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets",
  );
  const actual = yield* fs
    .realPath(assets)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
  if (actual === undefined) return;
  const expected = path.join(
    yield* fs.realPath(context.appOutDir),
    path.relative(context.appOutDir, assets),
  );
  // Never follow a staged link out of the build tree.
  if (actual !== expected) return yield* new UnpackedAssetsSymlinkError({ path: assets });
  for (const entry of yield* fs.readDirectoryEntries(actual)) {
    // Directory entries report symlinks as their own type, so `utimes` only touches regular files.
    if (entry.type === "File") {
      yield* fs.utimes(path.join(actual, entry.name), assetModifiedTime, assetModifiedTime);
    }
  }
});

const plistString = (plist: string, key: string) =>
  new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];

/**
 * macOS keeps the Local Network permission by the ID inside an app's executable (TN3179). Electron
 * gives every app built on the same version the same one, and one app's refusal then hits another.
 */
const giveOwnProgramIdsEffect = Effect.fn("giveOwnProgramIds")(function* (
  context: AfterPackContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const frameworks = path.join(app, "Contents/Frameworks");
  const helpers = (yield* fs.readDirectory(frameworks)).filter((name) => name.endsWith(".app"));
  for (const bundle of [app, ...helpers.map((name) => path.join(frameworks, name))]) {
    const plist = yield* fs.readFileString(path.join(bundle, "Contents/Info.plist"));
    const executable = plistString(plist, "CFBundleExecutable");
    const bundleId = plistString(plist, "CFBundleIdentifier");
    if (executable === undefined || bundleId === undefined) {
      return yield* new ProgramIdError({
        bundle,
        cause: "Its Info.plist names no executable or ID",
      });
    }
    const file = path.join(bundle, "Contents/MacOS", executable);
    const program = Buffer.from(yield* fs.readFile(file));
    yield* Effect.try({
      try: () => setProgramId(program, bundleId),
      catch: (cause) => new ProgramIdError({ bundle, cause }),
    });
    yield* fs.writeFile(file, program);
  }
});

const afterPackEffect = Effect.fn("macosAfterPack")(function* (context: AfterPackContext) {
  yield* pinUnpackedAssetTimes(context);
  yield* Effect.tryPromise({
    try: () => prepareServerCompileCache(context),
    catch: (cause) => new ServerCompileCacheError({ cause }),
  });
  // Last: the compile cache runs the app, which macOS refuses between here and signing.
  yield* giveOwnProgramIdsEffect(context);
});

export default function afterPack(context: AfterPackContext): Promise<void> {
  return afterPackEffect(context).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
}

export function giveOwnProgramIds(context: AfterPackContext): Promise<void> {
  return giveOwnProgramIdsEffect(context).pipe(
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  );
}
