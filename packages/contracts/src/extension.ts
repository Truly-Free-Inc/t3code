import { extensionContracts } from "@t3tools/extension/contracts";
import {
  extensionContractProblems,
  extensionRpcPrefix,
  type ExtensionAccess,
  type ExtensionContracts,
} from "@t3tools/extension-api";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "./auth.ts";

/**
 * The extension this process runs (docs/internals/18_extension-slot.md and 19_runtime-addon.md).
 * It is installed at most once: at import, by the build-time slot, or later, by the add-on loader
 * once it has verified and registered a downloaded add-on. Everything keyed by extension RPC reads
 * this registry when it runs, never a copy taken at import.
 */
let installed: ExtensionContracts | null = null;
let installedAtBuild = false;

const scopeFor = (access: ExtensionAccess): AuthEnvironmentScope =>
  access === "write" ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope;

/** The scope each extension RPC needs, by tag; filled when an extension is installed. */
export const EXTENSION_RPC_SCOPES: Readonly<Record<string, AuthEnvironmentScope>> = {};

/** The installed extension's contracts, or null when this process runs none. */
export const installedExtension = (): ExtensionContracts | null => installed;

/** Whether the installed extension came with the build rather than as a downloaded add-on. */
export const isBuildExtension = (): boolean => installedAtBuild;

/**
 * Installs `contracts` as this process's extension. Throws when they are invalid or another
 * extension is already installed; installing the same contracts again does nothing.
 */
export const installExtension = (contracts: ExtensionContracts): void => {
  if (installed === contracts) return;
  if (installed !== null) {
    throw new Error(`The ${installed.id} extension is already installed.`);
  }
  const problems = extensionContractProblems(contracts);
  if (problems.length > 0) {
    throw new Error(`The extension is invalid: ${problems.join("; ")}.`);
  }
  Object.assign(
    EXTENSION_RPC_SCOPES,
    Object.fromEntries(
      Object.entries(contracts.access as Record<string, ExtensionAccess>).map(([tag, access]) => [
        tag,
        scopeFor(access),
      ]),
    ),
  );
  installed = contracts;
};

// The build-time slot. Invalid contracts throw here, at import, so a broken extension fails the
// build's first test rather than a user's session.
if (extensionContracts !== null) {
  installExtension(extensionContracts);
  installedAtBuild = true;
}

/** Whether `method` is one of the installed extension's RPCs. */
export const isExtensionRpcMethod = (method: string) =>
  installed !== null &&
  method.startsWith(extensionRpcPrefix(installed.id)) &&
  Object.hasOwn(EXTENSION_RPC_SCOPES, method);

/**
 * Adds the installed extension's RPCs to a group without changing its static type: the built-in
 * group is near TypeScript's instantiation limit. `WsRpcGroup` applies this when it is built, so a
 * runtime add-on's RPCs arrive later through `lateExtensionRpcGroup`.
 */
export const withExtensionRpcs = <G extends RpcGroup.Any>(group: G): G =>
  installed === null
    ? group
    : ((group as unknown as RpcGroup.RpcGroup<never>).merge(
        installed.rpcs as unknown as RpcGroup.RpcGroup<never>,
      ) as unknown as G);

/**
 * The installed extension's RPCs when `group` was built without them (a runtime add-on, installed
 * after the socket groups were made), else null. Sockets add these per connection.
 */
export const lateExtensionRpcGroup = (group: {
  readonly requests: ReadonlyMap<string, unknown>;
}): RpcGroup.RpcGroup<never> | null => {
  if (installed === null) return null;
  const tags = [...installed.rpcs.requests.keys()];
  if (tags.every((tag) => group.requests.has(tag))) return null;
  return installed.rpcs as unknown as RpcGroup.RpcGroup<never>;
};

/** Empties the registry. For tests that install a runtime add-on in one process. */
export const resetInstalledExtensionForTest = (): void => {
  if (installedAtBuild) throw new Error("A build-time extension cannot be uninstalled.");
  installed = null;
  for (const tag of Object.keys(EXTENSION_RPC_SCOPES)) {
    delete (EXTENSION_RPC_SCOPES as Record<string, AuthEnvironmentScope>)[tag];
  }
};
