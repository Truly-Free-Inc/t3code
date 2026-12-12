import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  type MessagingSignInPrompt,
  messagingSignInDismissal,
} from "./messagingSignInPrompt.logic";

/** Whether the prompt was dismissed this session; signing in forgets that, so an unbind asks again. */
export function useMessagingSignInDismissed(connected: boolean): boolean {
  const dismissed = useSyncExternalStore(
    messagingSignInDismissal.subscribe,
    messagingSignInDismissal.get,
    () => false,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the session dismissal in session storage once signed in, so a later unbind prompts again
  useEffect(() => {
    if (connected) messagingSignInDismissal.clear();
  }, [connected]);
  return dismissed;
}

/** The prompt's look; `signIn` is the one-click TruSphere sign-in for the `sign-in` case. */
export function MessagingSignInCard({
  prompt,
  variant,
  dismissible,
  dismissed,
  signIn,
  className,
  onNavigate,
}: {
  readonly prompt: MessagingSignInPrompt;
  /** `card` for the sidebar, `panel` for a page. */
  readonly variant: "card" | "panel";
  readonly dismissible: boolean;
  readonly dismissed: boolean;
  readonly signIn: ReactNode;
  readonly className?: string | undefined;
  readonly onNavigate?: (() => void) | undefined;
}) {
  const gt = useGT();
  if (prompt.kind === "hidden" || (dismissible && dismissed)) return null;

  const card = variant === "card";
  const settingsLink = (
    <div>
      <Button
        size="xs"
        variant="outline"
        render={<Link to="/settings/messaging" onClick={onNavigate} />}
      >
        <T>Open Settings → Messaging</T>
      </Button>
    </div>
  );

  return (
    <section
      aria-label={gt`Messaging sign-in`}
      className={cn(
        "relative flex flex-col gap-2 rounded-md border",
        card
          ? "mx-2 border-sidebar-border/60 p-3 text-sidebar-muted-foreground text-xs"
          : "w-full max-w-lg border-border bg-card p-4 text-left text-muted-foreground text-sm",
        className,
      )}
    >
      {dismissible ? (
        <div className="absolute top-1.5 right-1.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Hide until next time`}
            title={gt`Hide until next time`}
            onClick={messagingSignInDismissal.dismiss}
          >
            <XIcon />
          </Button>
        </div>
      ) : null}
      <p className={cn("pe-6 font-medium text-foreground", card ? "text-xs" : "text-sm")}>
        {prompt.kind === "sign-in" ? (
          <T>Sign in with TruSphere</T>
        ) : (
          <T>Messaging isn't connected</T>
        )}
      </p>
      {prompt.kind === "sign-in" ? (
        <>
          <p>
            <T>
              Message teammates and your org's team bots. Sign in once with your work Google
              account.
            </T>
          </p>
          {signIn}
        </>
      ) : prompt.kind === "no-trusphere" ? (
        <>
          <p>
            <T>This server has no TruSphere sign-in set up, so it can't sign you in to your org.</T>
          </p>
          {settingsLink}
        </>
      ) : (
        <>
          <p>
            <T>
              This server has no Messaging address set up, which is normal for a dev or custom
              server. Add one to sign in to your org.
            </T>
          </p>
          {settingsLink}
        </>
      )}
    </section>
  );
}
