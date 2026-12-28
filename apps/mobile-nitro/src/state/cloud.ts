import {
  hasRelayRoute,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  createManagedRelayQueryManager,
  deregisterManagedRelayEnvironment,
  ManagedRelay,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import { createRelayEnvironmentDiscoveryAtoms } from "@t3tools/client-runtime/state/relay";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayHostRequest } from "@t3tools/contracts/relay";
import {
  finishTruSphereSignIn,
  revokeTeamRelayKey,
  startTruSphereSignIn,
  TEAM_RELAY_SESSION_TOKEN,
  type PendingTruSphereSignIn,
  type TeamRelayAccount,
} from "@t3tools/client-runtime/team-relay-account";
import { useAtomValue } from "@effect/atom-react";
import { T3Clerk } from "app-t3clerk";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ViewController } from "nitro-ui-renderer";

import {
  setPushRegistrationSession,
  unregisterPushDevice,
} from "../features/notifications/pushRegistration.ts";
import {
  CLERK_PUBLISHABLE_KEY,
  CLERK_RELAY_JWT_TEMPLATE,
  TEAM_RELAY_CONFIG,
  TEAM_RELAY_RETURN_URL,
} from "../cloud/config.ts";
import { deleteDpopProofKey } from "../cloud/dpop.ts";
import {
  deleteStoredTeamRelayAccount,
  getTeamRelayAccount,
  loadStoredTeamRelayAccount,
  registerTeamRelayInactiveHandler,
  saveStoredTeamRelayAccount,
  setTeamRelayAccountState,
} from "../cloud/teamRelayStore.ts";
import { connectionAtomRuntime, relayAtomRuntime } from "../connection/runtime.ts";
import { clearMessagingPrefs } from "../features/messaging/messagingPrefsStore.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { markStartupPhase } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { forgetRelayAccount, rememberRelayAccount } from "./relaySessionRestore.ts";

export interface CloudAccount {
  readonly userId: string;
  readonly email: string | null;
}

/** The signed-in T3 Connect account, or `null`. Read with `useAtomValue`. */
export const cloudAccountAtom = Atom.make<CloudAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account"),
);

export const relayEnvironmentDiscovery =
  createRelayEnvironmentDiscoveryAtoms(connectionAtomRuntime);

/** Environments on the account that this device has not added yet. */
export const availableRelayEnvironmentsAtom = Atom.make((get) => {
  const discovery = get(relayEnvironmentDiscovery.stateValueAtom);
  const catalog = get(environmentCatalog.catalogValueAtom);
  const registered = new Set<string>();
  for (const [environmentId, entry] of catalog.entries) {
    if (hasRelayRoute(entry)) registered.add(environmentId);
  }
  return [...discovery.environments.values()].filter(
    (entry) => !registered.has(entry.environment.environmentId),
  );
}).pipe(Atom.withLabel("nitro:available-relay-environments"));

/** False until Clerk has loaded the stored client, like Clerk's `isLoaded`. */
export const cloudAccountLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account-loaded"),
);

/** The account's registered servers, for the T3 Connect profile page. */
export const managedRelayQueries = createManagedRelayQueryManager(relayAtomRuntime, {
  onHostLinked: (registry) =>
    void runAtomCommand(registry, relayEnvironmentDiscovery.refreshAfterMutation, undefined),
});

export const deregisterRelayEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:deregister-environment",
  concurrency: {
    mode: "serial",
    key: (input: { readonly accountId: string; readonly environmentId: EnvironmentId }) =>
      input.accountId,
  },
  execute: (input, registry) => deregisterManagedRelayEnvironment(registry, input),
});

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:managed-relay:decide-host-request",
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueries.decideHostRequest>[1], registry) =>
    managedRelayQueries.decideHostRequest(registry, input),
});

const EMPTY_HOST_REQUESTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayHostRequest>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:managed-relay:host-requests:none"));

/** Pending and approved machine requests. Polls while a component reads it. */
export function useManagedRelayHostRequests() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const result = useAtomValue(
    accountId === null ? EMPTY_HOST_REQUESTS_ATOM : managedRelayQueries.hostRequestsAtom(accountId),
  );
  return {
    ...readManagedRelaySnapshotState(result),
    accountId,
    refresh: () => {
      if (accountId !== null) managedRelayQueries.refreshHostRequests(appAtomRegistry, accountId);
    },
  };
}

let clerk: T3Clerk | undefined;
const nativeClerk = () => (clerk ??= new T3Clerk());

let started: Promise<void> | undefined;
let retryOnActiveInstalled = false;

function ensureRetryOnActive(): void {
  if (retryOnActiveInstalled) return;
  retryOnActiveInstalled = true;
  onAppStateChange((state) => {
    if (state === "active" && !appAtomRegistry.get(cloudAccountLoadedAtom)) {
      void startCloudAccount().catch(() => undefined);
    }
  });
}

const readRelayClerkToken = async () => {
  markStartupPhase("Clerk relay token started");
  try {
    return (await nativeClerk().getToken(CLERK_RELAY_JWT_TEMPLATE)) ?? null;
  } finally {
    markStartupPhase("Clerk relay token finished");
  }
};

function activate(): void {
  const user = nativeClerk().getUser();
  if (user === undefined) {
    deactivate();
    return;
  }
  // The same account keeps the session restored at launch, so its connects stay authorized.
  setManagedRelaySession(appAtomRegistry, {
    accountId: user.id,
    readClerkToken: readRelayClerkToken,
  });
  rememberRelayAccount(user.id, readRelayClerkToken);
  const managedSession = appAtomRegistry.get(managedRelaySessionAtom);
  setPushRegistrationSession(
    managedSession && {
      accountId: managedSession.accountId,
      readClerkToken: () => Effect.runPromise(managedSession.readClerkToken()),
    },
  );
  appAtomRegistry.set(cloudAccountAtom, { userId: user.id, email: user.primaryEmail ?? null });
}

function deactivate(): void {
  forgetRelayAccount();
  setPushRegistrationSession(null);
  setManagedRelaySession(appAtomRegistry, null);
  appAtomRegistry.set(cloudAccountAtom, null);
}

function restoreClerkSession(): Promise<void> {
  markStartupPhase("Clerk restore started");
  return nativeClerk()
    .configure(CLERK_PUBLISHABLE_KEY)
    .finally(() => markStartupPhase("Clerk restore finished"));
}

const readTeamRelaySessionToken = async () => TEAM_RELAY_SESSION_TOKEN;

function activateTeamRelay(account: TeamRelayAccount): void {
  setTeamRelayAccountState(account);
  setManagedRelaySession(appAtomRegistry, {
    accountId: account.personId,
    readClerkToken: readTeamRelaySessionToken,
  });
  rememberRelayAccount(account.personId, readTeamRelaySessionToken);
  appAtomRegistry.set(cloudAccountAtom, {
    userId: account.personId,
    email: account.displayName.trim() ? account.displayName : null,
  });
}

let pendingTruSphereSignIn: {
  readonly pending: PendingTruSphereSignIn;
  readonly onAccountSignedIn?: ((accountId: string) => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
} | null = null;

const startTruSphereSignInCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:cloud:start-trusphere-sign-in",
  execute: (input: Parameters<typeof startTruSphereSignIn>[0]) => startTruSphereSignIn(input),
});

const finishTruSphereSignInCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:cloud:finish-trusphere-sign-in",
  execute: (input: Parameters<typeof finishTruSphereSignIn>[0]) => finishTruSphereSignIn(input),
});

const revokeTeamRelayKeyCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:cloud:revoke-team-relay-key",
  execute: (account: TeamRelayAccount) => revokeTeamRelayKey(account),
});

/** Handles `<scheme>://auth/trusphere-return` links delivered by the system browser. */
export async function handleTruSphereReturnUrl(url: string): Promise<boolean> {
  if (!url.includes("://auth/trusphere-return")) return false;
  const active = pendingTruSphereSignIn;
  if (active === null) return true;
  pendingTruSphereSignIn = null;
  try {
    const finished = await runAtomCommand(
      appAtomRegistry,
      finishTruSphereSignInCommand,
      { pending: active.pending, link: url },
      { reportFailure: false, reportDefect: false },
    );
    if (finished._tag !== "Success") return true;
    const account = finished.value;
    const previous = getTeamRelayAccount();
    if (previous !== null && previous.personId !== account.personId) {
      await removeTeamRelayEnvironmentsLocal();
    }
    if (previous !== null && previous.secretKey !== account.secretKey) {
      void runAtomCommand(appAtomRegistry, revokeTeamRelayKeyCommand, previous, {
        reportFailure: false,
        reportDefect: false,
      });
    }
    saveStoredTeamRelayAccount(account);
    activateTeamRelay(account);
    appAtomRegistry.set(cloudAccountLoadedAtom, true);
    active.onAccountSignedIn?.(account.personId);
  } catch {
    // Sign-in failed or was cancelled; leave the previous state intact.
  } finally {
    active.onDismiss?.();
  }
  return true;
}

async function removeTeamRelayEnvironmentsLocal(): Promise<void> {
  await clearMessagingPrefs();
  for (const command of [environmentCatalog.removeRelayEnvironments, resetRelayTokenCache]) {
    const result = await runAtomCommand(appAtomRegistry, command, undefined);
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  }
}

let activeTeamRelaySignOut: Promise<void> | null = null;

registerTeamRelayInactiveHandler((account) => {
  const current = getTeamRelayAccount();
  if (current === null || current.secretKey !== account.secretKey) return;
  if (activeTeamRelaySignOut !== null) return;
  activeTeamRelaySignOut = (async () => {
    setTeamRelayAccountState(null);
    deactivate();
    deleteStoredTeamRelayAccount();
    deleteDpopProofKey(t3Platform());
    await removeTeamRelayEnvironmentsLocal().catch(() => undefined);
  })().finally(() => {
    activeTeamRelaySignOut = null;
  });
});

/** Configures the account provider and restores a stored session. Call once at app start. */
export function startCloudAccount(): Promise<void> {
  const teamRelayConfig = TEAM_RELAY_CONFIG;
  if (teamRelayConfig !== null) {
    started ??= Promise.resolve().then(() => {
      const stored = loadStoredTeamRelayAccount();
      if (stored !== null && stored.relayUrl === teamRelayConfig.relayUrl) {
        activateTeamRelay(stored);
      } else {
        setTeamRelayAccountState(null);
        deactivate();
      }
      appAtomRegistry.set(cloudAccountLoadedAtom, true);
    });
    return started;
  }
  ensureRetryOnActive();
  started ??= restoreClerkSession()
    .then(() => {
      activate();
      appAtomRegistry.set(cloudAccountLoadedAtom, true);
    })
    .catch((error: unknown) => {
      started = undefined;
      throw error;
    });
  return started;
}

/**
 * Presents the account sheet (Clerk, or TruSphere browser OAuth in Team Relay builds).
 * Signing out drops this device's relay state too.
 * `onAccountSignedIn` runs once the sheet closes on an account that signed in while it was open.
 */
export async function presentCloudAccount(
  connectPage: ViewController,
  onAccountSignedIn?: (accountId: string) => void,
  onDismiss?: () => void,
): Promise<void> {
  await startCloudAccount();
  if (TEAM_RELAY_CONFIG !== null) {
    const existing = getTeamRelayAccount();
    if (existing !== null) {
      await signOutOfConnect();
      onDismiss?.();
      return;
    }
    const startedResult = await runAtomCommand(
      appAtomRegistry,
      startTruSphereSignInCommand,
      {
        config: TEAM_RELAY_CONFIG,
        returnUrl: TEAM_RELAY_RETURN_URL,
      },
      { reportFailure: false, reportDefect: false },
    );
    if (startedResult._tag !== "Success") throw squashAtomCommandFailure(startedResult);
    const { pending, authorizeUrl } = startedResult.value;
    pendingTruSphereSignIn = { pending, onAccountSignedIn, onDismiss };
    await t3Platform().openURL(authorizeUrl);
    return;
  }
  const before = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
  nativeClerk().presentAccount(
    connectPage,
    activate,
    () => void signOutOfConnect().catch(() => undefined),
    () => {
      onDismiss?.();
      const after = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
      if (after !== null && after !== before) onAccountSignedIn?.(after);
    },
  );
}

const resetRelayTokenCache = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:reset-relay-token-cache",
  execute: (_input: void) =>
    ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
});

/** Drops relay environments and relay tokens locally, then ends the account session. */
export async function signOutOfConnect(): Promise<void> {
  if (TEAM_RELAY_CONFIG !== null) {
    if (activeTeamRelaySignOut !== null) return activeTeamRelaySignOut;
    const account = getTeamRelayAccount();
    activeTeamRelaySignOut = (async () => {
      if (account !== null) {
        await runAtomCommand(appAtomRegistry, revokeTeamRelayKeyCommand, account, {
          reportFailure: false,
          reportDefect: false,
        }).catch(() => undefined);
      }
      setTeamRelayAccountState(null);
      deactivate();
      deleteStoredTeamRelayAccount();
      deleteDpopProofKey(t3Platform());
      await removeTeamRelayEnvironmentsLocal();
    })().finally(() => {
      activeTeamRelaySignOut = null;
    });
    return activeTeamRelaySignOut;
  }
  // Before the session ends, so the relay stops pushing to this device.
  await unregisterPushDevice(readRelayClerkToken).catch(() => undefined);
  deactivate();
  await removeTeamRelayEnvironmentsLocal();
  await nativeClerk().signOut();
}

/** Adds a discovered relay environment to this device's catalog. */
export async function connectRelayEnvironment(
  environmentId: EnvironmentId,
  label: string,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new RelayConnectionRegistration({
      target: new RelayConnectionTarget({ environmentId, label }),
    }),
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}
