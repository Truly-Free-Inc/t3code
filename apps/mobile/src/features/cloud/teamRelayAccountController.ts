import {
  TEAM_RELAY_SESSION_TOKEN,
  TeamRelayRequestError,
  TruSphereSignInError,
  type PendingTruSphereSignIn,
  type TeamRelayAccount,
  type TeamRelayAccountConfig,
} from "@t3tools/client-runtime/team-relay-account";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react-native";

export type TruSphereSignInResult =
  | { readonly ok: true; readonly account: TeamRelayAccount }
  | { readonly ok: false; readonly cancelled: boolean; readonly error: string | null };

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
  }) => Promise<Exit.Exit<TeamRelayAccount, TruSphereSignInError | TeamRelayRequestError>>;
  readonly revokeKey: (account: TeamRelayAccount) => Promise<unknown>;
  readonly getDraftOwner: () => Promise<string | null>;
  readonly restoreDrafts: (accountId: string) => Promise<void>;
  readonly cleanUpAccountData: (accountId: string | null) => Promise<void>;
  readonly requestOnboarding: (accountId: string) => void;
  readonly clearOnboarding: () => void;
  readonly resolveMessage: () => Promise<(text: string | Msg) => string>;
}

const isTruSphereSignInError = Schema.is(TruSphereSignInError);
const isTeamRelayRequestError = Schema.is(TeamRelayRequestError);
const TEAM_RELAY_TOKEN_PROVIDER = async () => TEAM_RELAY_SESSION_TOKEN;

/**
 * Pure lifecycle controller for the phone's TruSphere / Team Relay account: startup restore,
 * browser PKCE sign-in, cross-user cleanup, sign-out (revoking + deleting both keys), and
 * immediate wipe on `KEY_INACTIVE`.
 */
export function createTeamRelayAccountController(deps: TeamRelayAccountControllerDeps) {
  let activeSignOut: Promise<void> | null = null;
  let restoreStarted: Promise<void> | null = null;

  const activate = (account: TeamRelayAccount) => {
    deps.setCurrentAccount(account);
    deps.setManagedSession({
      accountId: account.personId,
      readClerkToken: TEAM_RELAY_TOKEN_PROVIDER,
    });
  };

  const deactivate = () => {
    deps.setCurrentAccount(null);
    deps.setManagedSession(null);
  };

  const wipeLocal = async (accountId: string | null) => {
    deps.clearOnboarding();
    deactivate();
    await Promise.allSettled([deps.deleteStoredAccount(), deps.deleteDpopProofKey()]);
    await deps.cleanUpAccountData(accountId);
  };

  const describeSignInFailure = async (
    cause: Cause.Cause<TruSphereSignInError | TeamRelayRequestError>,
  ): Promise<{ readonly cancelled: boolean; readonly error: string | null }> => {
    const failure = Cause.squash(cause);
    if (isTruSphereSignInError(failure) && failure.reason === "cancelled") {
      return { cancelled: true, error: null };
    }
    const m = await deps.resolveMessage();
    if (isTruSphereSignInError(failure)) {
      return {
        cancelled: false,
        error:
          failure.reason === "wrong-link"
            ? m(msg("Sign-in returned an unexpected link. Please try again."))
            : m(msg("TruSphere did not approve the sign-in request.")),
      };
    }
    if (isTeamRelayRequestError(failure)) {
      if (failure.reason === "network" || failure.reason === "timeout") {
        return {
          cancelled: false,
          error: m(msg("Could not reach TruSphere or the relay. Check your connection.")),
        };
      }
      return {
        cancelled: false,
        error: m(msg("Sign-in was refused. Check your TruSphere access and try again.")),
      };
    }
    return {
      cancelled: false,
      error: m(msg("Could not finish signing in with TruSphere.")),
    };
  };

  const restore = (): Promise<void> => {
    restoreStarted ??= (async () => {
      try {
        const config = deps.getConfig();
        if (config === null) {
          deactivate();
          return;
        }
        const stored = await deps.loadStoredAccount();
        if (stored === null || stored.relayUrl !== config.relayUrl) {
          deactivate();
          return;
        }
        const storedDraftOwner = await deps.getDraftOwner().catch(() => null);
        if (storedDraftOwner !== null && storedDraftOwner !== stored.personId) {
          await deps.cleanUpAccountData(storedDraftOwner);
        }
        await deps.restoreDrafts(stored.personId).catch(() => undefined);
        activate(stored);
      } catch {
        deactivate();
      } finally {
        deps.setLoaded(true);
      }
    })();
    return restoreStarted;
  };

  const signIn = async (): Promise<TruSphereSignInResult> => {
    const config = deps.getConfig();
    if (config === null) {
      const m = await deps.resolveMessage();
      return {
        ok: false,
        cancelled: false,
        error: m(msg("TruSphere sign-in is not configured in this build.")),
      };
    }
    const started = await deps.startSignIn({
      config: { relayUrl: config.relayUrl, truSphereUrl: config.truSphereUrl },
      returnUrl: config.returnUrl,
    });
    if (Exit.isFailure(started)) {
      const m = await deps.resolveMessage();
      return {
        ok: false,
        cancelled: false,
        error: m(msg("Could not start TruSphere sign-in.")),
      };
    }
    const { pending, authorizeUrl } = started.value;
    const browserResult = await deps.openBrowserAuth(authorizeUrl, config.returnUrl);
    if (browserResult.type !== "success" || !browserResult.url) {
      return { ok: false, cancelled: true, error: null };
    }

    const finished = await deps.finishSignIn({ pending, link: browserResult.url });
    if (Exit.isFailure(finished)) {
      const described = await describeSignInFailure(finished.cause);
      return { ok: false, ...described };
    }

    const account = finished.value;
    const previous = deps.getCurrentAccount();
    const storedDraftOwner = await deps.getDraftOwner().catch(() => null);
    const previousId = previous?.personId ?? storedDraftOwner;
    if (previousId !== null && previousId !== account.personId) {
      await deps.cleanUpAccountData(previousId);
    }
    if (previous !== null && previous.secretKey !== account.secretKey) {
      void deps.revokeKey(previous).catch(() => undefined);
    }
    await deps.saveStoredAccount(account);
    await deps.restoreDrafts(account.personId).catch(() => undefined);
    activate(account);
    deps.setLoaded(true);
    deps.requestOnboarding(account.personId);
    return { ok: true, account };
  };

  const signOut = async (): Promise<void> => {
    if (activeSignOut !== null) return activeSignOut;
    const account = deps.getCurrentAccount();
    activeSignOut = (async () => {
      if (account !== null) {
        await deps.revokeKey(account).catch(() => undefined);
      }
      await wipeLocal(account?.personId ?? null);
    })().finally(() => {
      activeSignOut = null;
    });
    return activeSignOut;
  };

  const handleInactiveKey = (account: TeamRelayAccount): void => {
    const current = deps.getCurrentAccount();
    if (current === null || current.secretKey !== account.secretKey) return;
    if (activeSignOut !== null) return;
    activeSignOut = wipeLocal(account.personId).finally(() => {
      activeSignOut = null;
    });
  };

  return { restore, signIn, signOut, handleInactiveKey };
}
