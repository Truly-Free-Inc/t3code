import { getMessages, mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { FigcraftSession } from "./figcraftSessionClient";

const REFRESH_LEAD_SECONDS = 5 * 60;
const MIN_REFRESH_SECONDS = 5;
export const FIGCRAFT_RETRY_DELAY_MS = 60_000;

/** When to mint again: five minutes before expiry, or halfway for a token that short-lived. */
export function figcraftRefreshDelayMs(expiresInSeconds: number): number {
  const seconds = Math.max(expiresInSeconds - REFRESH_LEAD_SECONDS, expiresInSeconds / 2);
  return Math.max(seconds, MIN_REFRESH_SECONDS) * 1000;
}

export function figcraftSignInFailureNotice(
  error: unknown,
  resolve: MessageResolver = mSource,
): string {
  const reason = (error instanceof Error ? error.message : String(error))
    .trim()
    .replace(/\.+$/, "");
  return resolve(
    msg`Couldn't sign FigCraft in to the company server: ${{ reason: reason || resolve(msg("unknown error")) }}.`,
  );
}

/**
 * Signs a loaded FigCraft in and keeps it signed in: re-mints and re-sends before the token
 * expires, and retries a failure once after a minute. The token lives only in this call chain.
 * Returns a stop function that cancels timers and drops any answer still in flight.
 */
export function startFigcraftSignIn(input: {
  readonly fetchSession: () => Promise<FigcraftSession>;
  readonly signIn: (server: string, token: string) => void;
  readonly onNotice: (notice: string | null) => void;
}): () => void {
  let stopped = false;
  let retried = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delayMs: number) => {
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, delayMs);
  };

  const run = async () => {
    let session: FigcraftSession;
    try {
      session = await input.fetchSession();
    } catch (error) {
      if (stopped) return;
      const m = await getMessages();
      if (stopped) return;
      input.onNotice(figcraftSignInFailureNotice(error, m));
      if (!retried) {
        retried = true;
        schedule(FIGCRAFT_RETRY_DELAY_MS);
      }
      return;
    }
    if (stopped) return;
    retried = false;
    switch (session.status) {
      case "ready":
        input.onNotice(null);
        input.signIn(session.server, session.token);
        schedule(figcraftRefreshDelayMs(session.expiresIn));
        return;
      case "unbound":
        input.onNotice(session.message);
        return;
      case "disabled":
        input.onNotice(null);
        return;
    }
  };

  void run();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
