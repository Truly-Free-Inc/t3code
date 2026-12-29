import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import type { Marked } from "../errors/translatable.ts";
import type { TeamRelayAccount, TeamRelayAccountConfig } from "./account.ts";
import { TEAM_RELAY_SESSION_TOKEN } from "./managedRelay.ts";
import { TeamRelayRequestError } from "./request.ts";
import { TruSphereSignInError, type PendingTruSphereSignIn } from "./signIn.ts";

export type TruSphereSignInResult =
  | { readonly ok: true; readonly account: TeamRelayAccount }
  | { readonly ok: false; readonly error: Marked | null };

export interface TeamRelayAccountControllerDeps {
  readonly getConfig: () => (TeamRelayAccountConfig & { readonly returnUrl: string }) | null;
  readonly getCurrentAccount: () => TeamRelayAccount | null;
  readonly setCurrentAccount: (account: TeamRelayAccount | null) => void;
  readonly setLoaded: (loaded: boolean) => void;
  readonly setManagedSession: (
    session: {
      readonly accountId: string;
      readonly readClerkToken: () => Promise<string | null>;
    } | null,
  ) => void;
  /** Null when nothing usable is saved; rejects when secure storage can't be read right now. */
  readonly loadStoredAccount: () => Promise<TeamRelayAccount | null>;
  readonly saveStoredAccount: (account: TeamRelayAccount) => Promise<void>;
  readonly deleteStoredAccount: () => Promise<void>;
  readonly deleteDpopProofKey: () => Promise<void>;
  readonly startSignIn: (input: {
    readonly config: TeamRelayAccountConfig;
    readonly returnUrl: string;
  }) => Promise<
    Exit.Exit<{ readonly pending: PendingTruSphereSignIn; readonly authorizeUrl: string }, unknown>
  >;
  readonly openBrowserAuth: (
    authorizeUrl: string,
    returnUrl: string,
  ) => Promise<{ readonly type: string; readonly url?: string }>;
  readonly finishSignIn: (input: {
    readonly pending: PendingTruSphereSignIn;
    readonly link: string;
  }) => Promise<Exit.Exit<TeamRelayAccount, unknown>>;
  readonly revokeKey: (account: TeamRelayAccount) => Promise<unknown>;
  readonly getDraftOwner: () => Promise<string | null>;
  readonly restoreDrafts: (accountId: string) => Promise<void>;
  /** Removes the account's computers, threads and messages. Must reject if any of it stays. */
  readonly cleanUpAccountData: (accountId: string | null) => Promise<void>;
  readonly requestOnboarding: (accountId: string) => void;
  readonly clearOnboarding: () => void;
}

const isTruSphereSignInError = Schema.is(TruSphereSignInError);
const isTeamRelayRequestError = Schema.is(TeamRelayRequestError);
const readSessionToken = async () => TEAM_RELAY_SESSION_TOKEN;

const failed = (error: Marked | null): TruSphereSignInResult => ({ ok: false, error });

function signInFailure(cause: Cause.Cause<unknown>): TruSphereSignInResult {
  const failure = Cause.squash(cause);
  if (isTruSphereSignInError(failure)) {
    if (failure.reason === "cancelled") return failed(null);
    return failed(
      failure.reason === "wrong-link"
        ? msg("Sign-in returned an unexpected link. Please try again.")
        : msg("TruSphere did not approve the sign-in request."),
    );
  }
  if (isTeamRelayRequestError(failure)) {
    return failed(
      failure.reason === "network" || failure.reason === "timeout"
        ? msg("Could not reach TruSphere or the relay. Check your connection.")
        : msg("Sign-in was refused. Check your TruSphere access and try again."),
    );
  }
  return failed(msg("Could not finish signing in with TruSphere."));
}

/**
 * The phone's TruSphere account. One rule holds throughout: nobody is signed in while an earlier
 * account's data may still be on the phone. Cleanup that failed or was cut short runs again at
 * the next launch and before the next sign-in, and blocks that sign-in until it succeeds.
 */
export function createTeamRelayAccountController(deps: TeamRelayAccountControllerDeps) {
  let activeSignOut: Promise<void> | null = null;
  let restoring: Promise<void> | null = null;
  let cleanupPending = false;

  const activate = (account: TeamRelayAccount) => {
    deps.setCurrentAccount(account);
    deps.setManagedSession({ accountId: account.personId, readClerkToken: readSessionToken });
  };

  const deactivate = () => {
    deps.setCurrentAccount(null);
    deps.setManagedSession(null);
  };

  const draftOwner = () => deps.getDraftOwner().catch(() => null);

  const cleanUp = async (accountId: string | null) => {
    cleanupPending = true;
    await deps.cleanUpAccountData(accountId);
    cleanupPending = false;
  };

  const wipe = async (accountId: string | null) => {
    deps.clearOnboarding();
    deactivate();
    const [stored] = await Promise.allSettled([
      deps.deleteStoredAccount(),
      deps.deleteDpopProofKey(),
    ]);
    await cleanUp(accountId ?? (await draftOwner()));
    if (stored.status === "rejected") throw stored.reason;
  };

  const restoreOnce = async (): Promise<{ readonly readable: boolean }> => {
    const config = deps.getConfig();
    if (config === null) {
      deactivate();
      return { readable: true };
    }
    let stored: TeamRelayAccount | null;
    try {
      stored = await deps.loadStoredAccount();
    } catch {
      deactivate();
      return { readable: false };
    }
    if (stored === null || stored.relayUrl !== config.relayUrl) {
      // Also finishes a sign-out that was cut short after the key was deleted.
      await wipe(null).catch(() => undefined);
      return { readable: true };
    }
    const owner = await draftOwner();
    if (owner !== null && owner !== stored.personId) {
      try {
        await cleanUp(owner);
      } catch {
        deactivate();
        return { readable: true };
      }
    }
    await deps.restoreDrafts(stored.personId).catch(() => undefined);
    activate(stored);
    return { readable: true };
  };

  /** Runs once, or again after secure storage couldn't be read. */
  const restore = (): Promise<void> => {
    restoring ??= restoreOnce().then(({ readable }) => {
      if (!readable) restoring = null;
      deps.setLoaded(true);
    });
    return restoring;
  };

  const attemptSignIn = async (): Promise<TruSphereSignInResult> => {
    const config = deps.getConfig();
    if (config === null) return failed(msg("TruSphere sign-in is not configured in this build."));
    await restore();
    const started = await deps.startSignIn({
      config: { relayUrl: config.relayUrl, truSphereUrl: config.truSphereUrl },
      returnUrl: config.returnUrl,
    });
    if (Exit.isFailure(started)) return failed(msg("Could not start TruSphere sign-in."));
    const { pending, authorizeUrl } = started.value;
    const browser = await deps.openBrowserAuth(authorizeUrl, config.returnUrl);
    if (browser.type !== "success" || !browser.url) return failed(null);
    const finished = await deps.finishSignIn({ pending, link: browser.url });
    if (Exit.isFailure(finished)) return signInFailure(finished.cause);

    const account = finished.value;
    await activeSignOut?.catch(() => undefined);
    const previous = deps.getCurrentAccount();
    try {
      const previousId = previous?.personId ?? (await draftOwner());
      if (cleanupPending || (previousId !== null && previousId !== account.personId)) {
        await cleanUp(previousId);
      }
      await deps.saveStoredAccount(account);
    } catch {
      void deps.revokeKey(account).catch(() => undefined);
      return failed(
        msg("Couldn't set up your account on this phone. Restart the app and try again."),
      );
    }
    if (previous !== null && previous.secretKey !== account.secretKey) {
      void deps.revokeKey(previous).catch(() => undefined);
    }
    await deps.restoreDrafts(account.personId).catch(() => undefined);
    activate(account);
    deps.setLoaded(true);
    deps.requestOnboarding(account.personId);
    return { ok: true, account };
  };

  const signIn = (): Promise<TruSphereSignInResult> =>
    attemptSignIn().catch(() => failed(msg("Could not finish signing in with TruSphere.")));

  const startWipe = (account: TeamRelayAccount | null, revoke: boolean): Promise<void> => {
    activeSignOut ??= (async () => {
      if (revoke && account !== null) await deps.revokeKey(account).catch(() => undefined);
      await wipe(account?.personId ?? null);
    })().finally(() => {
      activeSignOut = null;
    });
    return activeSignOut;
  };

  /** Rejects when some of the account's data is still on the phone. */
  const signOut = (): Promise<void> => startWipe(deps.getCurrentAccount(), true);

  /** The relay said this key no longer has access. */
  const handleInactiveKey = (account: TeamRelayAccount): void => {
    if (deps.getCurrentAccount()?.secretKey !== account.secretKey) return;
    void startWipe(account, false).catch(() => undefined);
  };

  return { restore, signIn, signOut, handleInactiveKey };
}
