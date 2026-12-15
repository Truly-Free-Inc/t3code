import { brandText } from "../../packages/shared/src/installIdentity.ts";

const APP_MODULE = /\.(?:[cm]?[jt]sx?|json)(?:\?|$)/;

/**
 * Rewrites upstream's product names and site links in every first-party module of a bundle
 * (see `brandText`), so the fork's builds say TruCode without editing upstream's copy. Shared by
 * the web (Vite) build and the server and desktop (tsdown) packs.
 */
export function installIdentityBrandingTransform() {
  return {
    name: "t3code:install-identity-branding-transform",
    transform(code: string, id: string) {
      if (id.startsWith("\0") || id.includes("/node_modules/") || !APP_MODULE.test(id)) {
        return null;
      }
      const branded = brandText(code);
      // Renames keep their length, so the incoming map still holds; a rewritten link shifts only
      // the columns after it on its own line.
      return branded === code ? null : { code: branded, map: null };
    },
  };
}

/** Adds the branding transform to each tsdown pack entry. */
export function withInstallIdentityBranding<Entry extends { readonly plugins?: unknown }>(
  entries: ReadonlyArray<Entry>,
): Entry[] {
  return entries.map((entry) => ({
    ...entry,
    plugins: [
      ...(Array.isArray(entry.plugins) ? entry.plugins : []),
      installIdentityBrandingTransform(),
    ],
  }));
}
