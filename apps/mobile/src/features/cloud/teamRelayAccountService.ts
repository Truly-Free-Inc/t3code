import { ManagedRelay, setManagedRelaySession } from "@t3tools/client-runtime/relay";
import {
  finishTruSphereSignIn,
  revokeTeamRelayKey,
  startTruSphereSignIn,
} from "@t3tools/client-runtime/team-relay-account";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as WebBrowser from "expo-web-browser";
import { getMessages } from "gt-react-native";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getComposerCloudAccountId,
  restoreCloudComposerDrafts,
} from "../../state/use-composer-drafts";
import { clearMessagingPrefs } from "../messaging/messagingPrefsStore";
import { removeCloudEnvironments } from "./cloud-drafts";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";
import { deleteDpopProofKey } from "./dpop";
import { resolveTeamRelayPublicConfig } from "./publicConfig";
import {
  createTeamRelayAccountController,
  type TruSphereSignInResult,
} from "./teamRelayAccountController";
import {
  deleteStoredTeamRelayAccount,
  getTeamRelayAccount,
  loadStoredTeamRelayAccount,
  registerTeamRelayInactiveHandler,
  saveStoredTeamRelayAccount,
  setTeamRelayAccountLoaded,
  setTeamRelayAccountState,
} from "./teamRelayAccountStore";

export type { TruSphereSignInResult };

const controller = createTeamRelayAccountController({
  getConfig: resolveTeamRelayPublicConfig,
  getCurrentAccount: getTeamRelayAccount,
  setCurrentAccount: setTeamRelayAccountState,
  setLoaded: setTeamRelayAccountLoaded,
  setManagedSession: (session) => setManagedRelaySession(appAtomRegistry, session),
  loadStoredAccount: loadStoredTeamRelayAccount,
  saveStoredAccount: saveStoredTeamRelayAccount,
  deleteStoredAccount: deleteStoredTeamRelayAccount,
  deleteDpopProofKey,
  startSignIn: (input) => runtime.runPromiseExit(startTruSphereSignIn(input)),
  openBrowserAuth: (authorizeUrl, returnUrl) =>
    WebBrowser.openAuthSessionAsync(authorizeUrl, returnUrl),
  finishSignIn: (input) => runtime.runPromiseExit(finishTruSphereSignIn(input)),
  revokeKey: (account) => runtime.runPromiseExit(revokeTeamRelayKey(account)),
  getDraftOwner: getComposerCloudAccountId,
  restoreDrafts: restoreCloudComposerDrafts,
  cleanUpAccountData: async (accountId) => {
    const [removal, reset] = await Promise.all([
      runAtomCommand(appAtomRegistry, removeCloudEnvironments, accountId, {
        reportFailure: false,
        reportDefect: false,
      }),
      settleAsyncResult(() =>
        runtime.runPromiseExit(
          ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
        ),
      ),
      clearMessagingPrefs(),
    ]);
    reportAtomCommandResult(removal, { label: "team relay account cleanup" });
    reportAtomCommandResult(reset, { label: "team relay account cleanup" });
  },
  requestOnboarding: requestConnectOnboarding,
  clearOnboarding: clearConnectOnboardingRequest,
  resolveMessage: getMessages,
});

registerTeamRelayInactiveHandler(controller.handleInactiveKey);

export const restoreTeamRelayAccount = controller.restore;
export const signInWithTruSphere = controller.signIn;
export const signOutOfTruSphere = controller.signOut;
