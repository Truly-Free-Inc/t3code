import { installedExtension, isBuildExtension, type InstalledAddon } from "@t3tools/contracts";
import { installAddonExtension, setExtensionAvailable } from "@t3tools/contracts/extensionHost";
import { registerServerExtension } from "@t3tools/extension/server";
import {
  extensionContractProblems,
  extensionToolPrefix,
  type ExtensionContracts,
} from "@t3tools/extension-api";
import type {
  ExtensionStoreFailure,
  ExtensionTool,
  RegisterServerExtension,
} from "@t3tools/extension-api/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as RpcSchema from "effect/rpc/RpcSchema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SignedHttpClient from "../signedHttp/SignedHttpClient.ts";

type RpcHandler = (payload: never, options: never) => unknown;

/** An extension as the server runs it. */
export interface RunningExtension {
  /** The extension's id while it runs and may be used; None otherwise. */
  readonly activeId: Option.Option<string>;
  /** Its contracts, whether or not it is active; null without an extension. */
  readonly contracts: ExtensionContracts | null;
  /** A handler for every extension RPC tag; those of an inactive extension fail. */
  readonly rpcHandlers: Readonly<Record<string, RpcHandler>>;
  readonly tools: ReadonlyArray<ExtensionTool>;
}

/**
 * The extension as one socket sees it: taken once when the socket opens, so the RPC group and the
 * handlers it serves agree. `changed` completes once the host has moved on from it (an add-on
 * installed, or access lost or regained), even if that happened before anyone waited.
 */
export interface ExtensionSnapshot {
  readonly running: RunningExtension;
  readonly changed: Effect.Effect<void>;
}

/**
 * The server's extension (docs/internals/18_extension-slot.md). A build-time extension registers
 * when the server starts; without one, the add-on loader may install one later, once
 * (19_runtime-addon.md). A registration that fails leaves the extension off and the server up.
 */
export class ServerExtensionHost extends Context.Service<
  ServerExtensionHost,
  {
    /** The extension as it runs now. */
    readonly current: Effect.Effect<RunningExtension>;
    /** The extension now, with a signal for when that stops being true; see `ExtensionSnapshot`. */
    readonly snapshot: Effect.Effect<ExtensionSnapshot>;
    /**
     * Registers a downloaded add-on and, when it runs, installs its contracts in the registry.
     * Refuses (false) when an extension is already installed or this one fails to register.
     */
    readonly install: (
      contracts: ExtensionContracts,
      register: RegisterServerExtension,
      addon: InstalledAddon,
    ) => Effect.Effect<boolean>;
    /**
     * Turns a runtime add-on's entry points off (access lost) or back on (access regained). Off,
     * its RPCs and tools refuse and clients stop seeing it; the code stays loaded until restart.
     */
    readonly setAvailable: (available: boolean) => Effect.Effect<void>;
    /** Completes when an extension starts running after startup; never without one. */
    readonly installedLater: Effect.Effect<RunningExtension>;
  }
>()("t3/extensions/ServerExtensionHost") {}

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const TOOL_NAME_PATTERN = /^[a-z0-9_]{1,64}$/u;

const storeFailure = (message: string): ExtensionStoreFailure => ({
  _tag: "ExtensionStoreFailure",
  message,
});

const checkName = (kind: string, name: string) =>
  NAME_PATTERN.test(name)
    ? Effect.void
    : Effect.fail(storeFailure(`${kind} name "${name}" must be 1-64 of [A-Za-z0-9._-].`));

const SettingsFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSettingsFile = Schema.decodeUnknownOption(SettingsFile);
const encodeSettingsFile = Schema.encodeEffect(SettingsFile);

const unavailable = (contracts: ExtensionContracts | null, id: string) => {
  const handlers: Record<string, RpcHandler> = {};
  for (const [tag, rpc] of contracts?.rpcs.requests ?? []) {
    const message = `The ${id} extension is not running on this server.`;
    handlers[tag] = RpcSchema.isStreamSchema(
      (rpc as unknown as { readonly successSchema: Schema.Top }).successSchema,
    )
      ? () => Stream.die(new Error(message))
      : () => Effect.die(new Error(message));
  }
  return handlers;
};

/** No extension. */
const none: RunningExtension = {
  activeId: Option.none(),
  contracts: null,
  rpcHandlers: {},
  tools: [],
};

const isStreamRpc = (rpc: unknown) =>
  RpcSchema.isStreamSchema((rpc as { readonly successSchema: Schema.Top }).successSchema);

/**
 * `running` with every entry point checking `isAvailable` first: a socket or agent session that
 * started before access was lost refuses from then on, whatever it holds.
 */
const gated = (running: RunningExtension, isAvailable: () => boolean): RunningExtension => {
  const id = Option.getOrUndefined(running.activeId);
  if (id === undefined || running.contracts === null) return running;
  const message = `The ${id} extension is not available to this server's account.`;
  const rpcHandlers: Record<string, RpcHandler> = {};
  for (const [tag, rpc] of running.contracts.rpcs.requests) {
    const handler = running.rpcHandlers[tag];
    if (handler === undefined) continue;
    const call = handler as (payload: unknown, options: unknown) => unknown;
    rpcHandlers[tag] = (
      isStreamRpc(rpc)
        ? (payload: unknown, options: unknown) =>
            Stream.unwrap(
              Effect.sync(() =>
                isAvailable()
                  ? (call(payload, options) as Stream.Stream<unknown, unknown>)
                  : Stream.die(new Error(message)),
              ),
            )
        : (payload: unknown, options: unknown) =>
            Effect.suspend(() =>
              isAvailable()
                ? (call(payload, options) as Effect.Effect<unknown, never>)
                : Effect.die(new Error(message)),
            )
    ) as RpcHandler;
  }
  const tools = running.tools.map((tool): ExtensionTool => ({
    ...tool,
    handle: (params) =>
      Effect.suspend(() =>
        isAvailable()
          ? tool.handle(params)
          : Effect.fail({ code: "capability_denied" as const, message }),
      ),
  }));
  return { ...running, rpcHandlers, tools };
};

/** Runs `register` for `contracts` with this server's services. Exported for tests. */
export const make = Effect.fnUntraced(function* (
  contracts: ExtensionContracts | null,
  register: RegisterServerExtension,
) {
  if (contracts === null) return none;
  const id = contracts.id;
  const http = yield* SignedHttpClient.SignedHttpClient;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;

  const settingsPath = path.join(config.stateDir, "extensions", `${id}.settings.json`);
  const initial = yield* fs.readFileString(settingsPath).pipe(
    Effect.map((text) => Option.getOrElse(decodeSettingsFile(text), () => ({}))),
    Effect.orElseSucceed(() => ({})),
  );
  const stored = yield* Ref.make<Readonly<Record<string, unknown>>>(initial);
  const writeSettings = Effect.fn("ServerExtensionHost.writeSettings")(
    function* (next: Readonly<Record<string, unknown>>) {
      yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
      const temporary = `${settingsPath}.${process.pid}.tmp`;
      yield* fs.writeFileString(temporary, `${yield* encodeSettingsFile(next)}\n`);
      yield* fs.rename(temporary, settingsPath);
      yield* Ref.set(stored, next);
    },
    Effect.mapError(() => storeFailure("The extension's settings could not be saved.")),
  );

  const secretName = (name: string) => `extension-${id}-${name}`;
  const fromSecretStore = <A>(effect: Effect.Effect<A, ServerSecretStore.SecretStoreError>) =>
    Effect.mapError(effect, () => storeFailure("The secret store failed."));

  let installed: Record<string, RpcHandler> | undefined;
  const tools: Array<ExtensionTool> = [];
  let registering = true;
  const toolPrefix = extensionToolPrefix(id);

  // A registration may fail with anything; the exit below records it whatever it is.
  const run = register as (
    ctx: Parameters<RegisterServerExtension>[0],
  ) => Effect.Effect<void, never, Scope.Scope>;
  const exit = yield* run({
    extensionId: id,
    environmentId,
    http,
    secrets: {
      get: (name) =>
        checkName("Secret", name).pipe(
          Effect.andThen(fromSecretStore(secretStore.get(secretName(name)))),
        ),
      set: (name, value) =>
        checkName("Secret", name).pipe(
          Effect.andThen(fromSecretStore(secretStore.set(secretName(name), value))),
        ),
      remove: (name) =>
        checkName("Secret", name).pipe(
          Effect.andThen(fromSecretStore(secretStore.remove(secretName(name)))),
        ),
    },
    settings: {
      get: (key, schema) =>
        Ref.get(stored).pipe(
          Effect.map((all) =>
            Object.hasOwn(all, key) ? Schema.decodeUnknownOption(schema)(all[key]) : Option.none(),
          ),
        ),
      set: (key, schema, value) =>
        checkName("Setting", key).pipe(
          Effect.andThen(
            Schema.encodeEffect(schema)(value).pipe(
              Effect.mapError(() => storeFailure(`Setting "${key}" did not encode.`)),
            ),
          ),
          Effect.flatMap((encoded) =>
            Ref.get(stored).pipe(
              Effect.flatMap((all) => writeSettings({ ...all, [key]: encoded })),
            ),
          ),
        ),
      remove: (key) =>
        Ref.get(stored).pipe(
          Effect.flatMap((all) => {
            if (!Object.hasOwn(all, key)) return Effect.void;
            const { [key]: _removed, ...rest } = all;
            return writeSettings(rest);
          }),
        ),
    },
    handle: (handlers) =>
      Effect.sync(() => {
        installed = handlers as unknown as Record<string, RpcHandler>;
      }),
    addAgentTool: (tool) =>
      Effect.sync(() => {
        if (registering) tools.push(tool as ExtensionTool);
      }),
  }).pipe(Effect.exit);
  registering = false;

  const problems: Array<string> = [];
  if (exit._tag === "Failure") problems.push(`registration failed: ${Cause.pretty(exit.cause)}`);
  if (installed === undefined) problems.push("ctx.handle was never called");
  for (const tag of contracts.rpcs.requests.keys()) {
    if (installed !== undefined && typeof installed[tag] !== "function") {
      problems.push(`no handler for ${tag}`);
    }
  }
  const toolNames = new Set<string>();
  for (const tool of tools) {
    if (!tool.name.startsWith(toolPrefix) || !TOOL_NAME_PATTERN.test(tool.name)) {
      problems.push(`tool "${tool.name}" must be named "${toolPrefix}<name>" in [a-z0-9_]`);
    }
    if (toolNames.has(tool.name)) problems.push(`tool "${tool.name}" is added twice`);
    toolNames.add(tool.name);
  }
  if (problems.length > 0 || installed === undefined) {
    yield* Effect.logError("the extension is disabled", { extension: id, problems });
    return {
      activeId: Option.none(),
      contracts,
      rpcHandlers: unavailable(contracts, id),
      tools: [],
    } satisfies RunningExtension;
  }
  yield* Effect.logInfo("the extension is running", { extension: id, tools: tools.length });
  return {
    activeId: Option.some(id),
    contracts,
    rpcHandlers: installed,
    tools,
  } satisfies RunningExtension;
});

type HostServices =
  | SignedHttpClient.SignedHttpClient
  | ServerSecretStore.ServerSecretStore
  | ServerConfig.ServerConfig
  | FileSystem.FileSystem
  | Path.Path
  | ServerEnvironment.ServerEnvironment;

interface HostState {
  readonly running: RunningExtension;
  /** Completed, and replaced, whenever `running` changes. */
  readonly changed: Deferred.Deferred<void>;
}

/**
 * The host, with the build's extension (`@t3tools/extension/*` as the bundler resolved it) already
 * registered when there is one. Exported for tests, which pass their own build extension.
 */
export const makeHost = Effect.fnUntraced(function* (
  buildContracts: ExtensionContracts | null,
  buildRegister: RegisterServerExtension,
) {
  const services = yield* Effect.context<HostServices>();
  // Registrations may fork fibers; a runtime add-on's live as long as the host does.
  const scope = yield* Effect.scope;
  let available = true;
  const isAvailable = () => available;
  const initial = yield* make(buildContracts, buildRegister);
  // The registered add-on, before availability: restored when access comes back.
  let installedRunning: RunningExtension | null = null;
  const state = yield* Ref.make<HostState>({
    running: initial,
    changed: yield* Deferred.make<void>(),
  });
  const later = yield* Deferred.make<RunningExtension>();
  const lock = yield* Semaphore.make(1);

  const publish = Effect.fnUntraced(function* (running: RunningExtension) {
    const next = yield* Deferred.make<void>();
    const previous = yield* Ref.getAndSet(state, { running, changed: next });
    yield* Deferred.succeed(previous.changed, undefined);
  });

  const install = (
    contracts: ExtensionContracts,
    register: RegisterServerExtension,
    addon: InstalledAddon,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const existing = installedExtension();
        if (existing !== null || Option.isSome((yield* Ref.get(state)).running.activeId)) {
          yield* Effect.logWarning("an add-on was not installed: an extension is already present", {
            extension: contracts.id,
            present: existing?.id,
          });
          return false;
        }
        const problems = extensionContractProblems(contracts);
        if (problems.length > 0) {
          yield* Effect.logError("the add-on's contracts are invalid", {
            extension: contracts.id,
            problems,
          });
          return false;
        }
        // One scope per attempt: whatever a failed registration started is closed with it.
        const attempt = yield* Scope.fork(scope);
        // The attempt's scope goes innermost: `services` carries the host's own scope.
        const running = yield* make(contracts, register).pipe(
          Scope.provide(attempt),
          Effect.provideContext(services),
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) && Option.isSome(exit.value.activeId)
              ? Effect.void
              : Scope.close(attempt, Exit.void),
          ),
        );
        if (Option.isNone(running.activeId)) return false;
        installAddonExtension(contracts, addon);
        installedRunning = gated(running, isAvailable);
        available = true;
        setExtensionAvailable(true);
        yield* publish(installedRunning);
        yield* Deferred.succeed(later, installedRunning);
        return true;
      }),
    );

  const setAvailable = (next: boolean) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (installedRunning === null || available === next) return;
        available = next;
        setExtensionAvailable(next);
        yield* publish(
          next
            ? installedRunning
            : {
                activeId: Option.none(),
                contracts: installedRunning.contracts,
                rpcHandlers: installedRunning.rpcHandlers,
                tools: [],
              },
        );
        yield* Effect.logInfo(
          next ? "the add-on is available again" : "the add-on is off: access was lost",
          { extension: installedRunning.contracts?.id },
        );
      }),
    );

  return ServerExtensionHost.of({
    current: Effect.map(Ref.get(state), (current) => current.running),
    snapshot: Effect.map(Ref.get(state), (current) => ({
      running: current.running,
      changed: Deferred.await(current.changed),
    })),
    install,
    setAvailable,
    installedLater: Deferred.await(later),
  });
});

/** A host with the given extension registered and nothing to install later. */
const staticHost = (running: RunningExtension) =>
  ServerExtensionHost.of({
    current: Effect.succeed(running),
    snapshot: Effect.succeed({ running, changed: Effect.never }),
    install: Effect.fn("ServerExtensionHost.install")(() => Effect.succeed(false)),
    setAvailable: Effect.fn("ServerExtensionHost.setAvailable")(() => Effect.void),
    installedLater: Effect.never,
  });

/** No extension now or later: for servers and tests built without the host. */
export const noExtensionHost = staticHost(none);

const layer = Layer.effect(
  ServerExtensionHost,
  makeHost(
    isBuildExtension() ? installedExtension() : null,
    registerServerExtension as RegisterServerExtension,
  ),
);

/** The extension host with the signed client over this server's binding. */
export const layerLive = <R>(
  credential: Layer.Layer<SignedHttpClient.SignedHttpCredential, never, R>,
) => layer.pipe(Layer.provide(SignedHttpClient.layerLive.pipe(Layer.provide(credential))));
