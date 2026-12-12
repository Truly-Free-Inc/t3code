import { useMessages } from "gt-react";

import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { TruSphereSignIn } from "../onboarding/TruSphereSignIn";
import { MessagingSignInCard, useMessagingSignInDismissed } from "./MessagingSignInCard";
import { messagingSignInPrompt } from "./messagingSignInPrompt.logic";
import { useTeamRelayChatEnvironmentId } from "./teamRelayAvailability";

/**
 * Asks anyone not signed in to Messaging to sign in with TruSphere, in one click, wherever they
 * land. Messaging is always on, so a dismissal lasts only this session and signing out brings
 * the prompt back. The sign-in is the same one Settings → Messaging uses, so remote clients get
 * the paste-a-code path.
 */
export function MessagingSignInPrompt({
  variant,
  dismissible = false,
  className,
  onNavigate,
}: {
  readonly variant: "card" | "panel" | "page" | "status";
  readonly dismissible?: boolean;
  readonly className?: string;
  readonly onNavigate?: () => void;
}) {
  const messages = useMessages();
  const { environments } = useEnvironments();
  const environmentId = useTeamRelayChatEnvironmentId();
  const statusQuery = useEnvironmentQuery(
    environmentId === null ? null : teamRelayEnvironment.status({ environmentId, input: {} }),
    messages,
  );
  const status = statusQuery.data;
  const prompt = messagingSignInPrompt({
    anyEnvironmentConnected: environments.some(
      (environment) => environment.connection.phase === "connected",
    ),
    environmentId,
    status,
    truSphereConfigured:
      (environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
        ?.settings.teamRelayTruSphereUrl ?? "") !== "",
  });
  const dismissed = useMessagingSignInDismissed(status?.state === "connected");
  return (
    <MessagingSignInCard
      prompt={prompt}
      variant={variant}
      dismissible={dismissible}
      dismissed={dismissed}
      className={className}
      onNavigate={onNavigate}
      signIn={
        prompt.kind === "sign-in" ? (
          <TruSphereSignIn
            environmentId={prompt.environmentId}
            size={variant === "page" ? "default" : "sm"}
            onReturn={statusQuery.refresh}
            onSignedIn={statusQuery.refresh}
          />
        ) : null
      }
    />
  );
}
