import type { EnvironmentId } from "@t3tools/contracts";

/** What `studio.figcraftSession` answers: a short-lived token for the company FigCraft server. */
export type FigcraftSession =
  | {
      readonly status: "ready";
      readonly server: string;
      readonly token: string;
      /** Seconds until the token expires. */
      readonly expiresIn: number;
    }
  | { readonly status: "disabled" }
  | { readonly status: "unbound"; readonly message: string };

/**
 * Mints a FigCraft session on the environment's server; rejects with an Error naming the reason.
 * Placeholder until `getStudioFigcraftSession` lands: FigCraft then runs local-only.
 */
export async function fetchFigcraftSession(
  _environmentId: EnvironmentId,
): Promise<FigcraftSession> {
  return { status: "disabled" };
}
