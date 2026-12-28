import {
  TEAM_RELAY_SESSION_TOKEN,
  type PendingTruSphereSignIn,
  type TeamRelayAccount,
} from "@t3tools/client-runtime/team-relay-account";
import * as Exit from "effect/Exit";
import { describe, expect, it } from "vite-plus/test";

import {
  createTeamRelayAccountController,
  type TeamRelayAccountControllerDeps,
} from "./teamRelayAccountController";

const CONFIG = {
  relayUrl: "https://chat.example.test",
  truSphereUrl: "https://trusphere.example.test",
  returnUrl: "trucode://auth/trusphere-return",
};

const ACCOUNT_PAT: TeamRelayAccount = {
  secretKey: "1".repeat(64),
  personId: "person-pat",
  displayName: "Pat Lee",
  relayUrl: CONFIG.relayUrl,
};

const ACCOUNT_SAM: TeamRelayAccount = {
  secretKey: "2".repeat(64),
  personId: "person-sam",
  displayName: "Sam Chen",
  relayUrl: CONFIG.relayUrl,
};

const makePending = (secretKey: string, state: string): PendingTruSphereSignIn => ({
  config: { relayUrl: CONFIG.relayUrl, truSphereUrl: CONFIG.truSphereUrl },
  secretKey,
  state,
  clientSessionId: "session-1",
  codeVerifier: "verifier-1",
  returnUrl: CONFIG.returnUrl,
});

function createHarness(overrides: Partial<TeamRelayAccountControllerDeps> = {}) {
  let current: TeamRelayAccount | null = null;
  let stored: TeamRelayAccount | null = null;
  let loaded = false;
  let session: {
    readonly accountId: string;
    readonly readClerkToken: () => Promise<string | null>;
  } | null = null;
  let dpopDeletions = 0;
  let onboardingCleared = 0;
  const onboarded: Array<string> = [];
  const cleaned: Array<string | null> = [];
  const restored: Array<string> = [];
  const revoked: Array<string> = [];

  const deps: TeamRelayAccountControllerDeps = {
    getConfig: () => CONFIG,
    getCurrentAccount: () => current,
    setCurrentAccount: (account) => {
      current = account;
    },
    setLoaded: (value) => {
      loaded = value;
    },
    setManagedSession: (value) => {
      session = value;
    },
    loadStoredAccount: async () => stored,
    saveStoredAccount: async (account) => {
      stored = account;
    },
    deleteStoredAccount: async () => {
      stored = null;
    },
    deleteDpopProofKey: async () => {
      dpopDeletions += 1;
    },
    startSignIn: async () =>
      Exit.succeed({
        pending: makePending(ACCOUNT_PAT.secretKey, "state-1"),
        authorizeUrl: "https://trusphere.example.test/api/v1/auth/relay/start?state=state-1",
      }),
    openBrowserAuth: async () => ({
      type: "success",
      url: `${CONFIG.returnUrl}?code=one-time&state=state-1`,
    }),
    finishSignIn: async () => Exit.succeed(ACCOUNT_PAT),
    revokeKey: async (account) => {
      revoked.push(account.personId);
    },
    getDraftOwner: async () => null,
    restoreDrafts: async (accountId) => {
      restored.push(accountId);
    },
    cleanUpAccountData: async (accountId) => {
      cleaned.push(accountId);
    },
    requestOnboarding: (accountId) => {
      onboarded.push(accountId);
    },
    clearOnboarding: () => {
      onboardingCleared += 1;
    },
    resolveMessage: async () => (value) => (typeof value === "string" ? value : String(value)),
    ...overrides,
  };

  return {
    controller: createTeamRelayAccountController(deps),
    state: () => ({
      current,
      stored,
      loaded,
      session,
      dpopDeletions,
      onboardingCleared,
      onboarded,
      cleaned,
      restored,
      revoked,
    }),
    seed: (account: TeamRelayAccount) => {
      current = account;
      stored = account;
    },
  };
}

describe("createTeamRelayAccountController", () => {
  it("completes browser PKCE sign-in, persists securely, and activates the relay session", async () => {
    const h = createHarness();
    const result = await h.controller.signIn();

    expect(result).toEqual({ ok: true, account: ACCOUNT_PAT });
    const s = h.state();
    expect(s.current).toEqual(ACCOUNT_PAT);
    expect(s.stored).toEqual(ACCOUNT_PAT);
    expect(s.loaded).toBe(true);
    expect(s.session?.accountId).toBe("person-pat");
    expect(await s.session?.readClerkToken()).toBe(TEAM_RELAY_SESSION_TOKEN);
    expect(s.restored).toEqual(["person-pat"]);
    expect(s.onboarded).toEqual(["person-pat"]);
  });

  it("cleans up the previous person's environments and revokes their key when switching accounts", async () => {
    const h = createHarness({
      startSignIn: async () =>
        Exit.succeed({
          pending: makePending(ACCOUNT_SAM.secretKey, "state-2"),
          authorizeUrl: "https://trusphere.example.test/api/v1/auth/relay/start?state=state-2",
        }),
      openBrowserAuth: async () => ({
        type: "success",
        url: `${CONFIG.returnUrl}?code=two&state=state-2`,
      }),
      finishSignIn: async () => Exit.succeed(ACCOUNT_SAM),
      getDraftOwner: async () => "person-pat",
    });
    h.seed(ACCOUNT_PAT);

    const result = await h.controller.signIn();
    expect(result).toEqual({ ok: true, account: ACCOUNT_SAM });
    const s = h.state();
    expect(s.cleaned).toEqual(["person-pat"]);
    expect(s.revoked).toEqual(["person-pat"]);
    expect(s.session?.accountId).toBe("person-sam");
  });

  it("revokes the key, deletes both stored keys, and removes environments on sign-out", async () => {
    const h = createHarness();
    h.seed(ACCOUNT_PAT);

    await h.controller.signOut();

    const s = h.state();
    expect(s.current).toBeNull();
    expect(s.stored).toBeNull();
    expect(s.session).toBeNull();
    expect(s.revoked).toEqual(["person-pat"]);
    expect(s.dpopDeletions).toBe(1);
    expect(s.onboardingCleared).toBe(1);
    expect(s.cleaned).toEqual(["person-pat"]);
  });

  it("wipes credentials on KEY_INACTIVE for the active key while ignoring stale keys", async () => {
    const h = createHarness();
    h.seed(ACCOUNT_SAM);

    h.controller.handleInactiveKey(ACCOUNT_PAT);
    expect(h.state().current).toEqual(ACCOUNT_SAM);
    expect(h.state().dpopDeletions).toBe(0);

    h.controller.handleInactiveKey(ACCOUNT_SAM);
    // Joins the wipe already under way.
    await h.controller.signOut();
    const s = h.state();
    expect(s.current).toBeNull();
    expect(s.stored).toBeNull();
    expect(s.dpopDeletions).toBe(1);
    expect(s.cleaned).toEqual(["person-sam"]);
  });
});
