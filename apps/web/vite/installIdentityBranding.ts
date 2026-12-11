// oxlint-disable effecttsgo/node-builtin-import -- Vite plugin hooks run outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { brandText } from "@t3tools/shared/installIdentity";
import type { Plugin } from "vite-plus";

const APP_MODULE = /\.(?:[cm]?[jt]sx?|json)(?:\?|$)/;

/**
 * Renames upstream's product in the built app: source copy, translation catalogs and index.html.
 * It runs after GT's compiler has hashed each message, so catalog keys still match. In dev the
 * runtime hashes the renamed text instead, so non-English copy that names the product shows in
 * English there.
 */
export function installIdentityBrandingPlugin(): Plugin {
  let outDir: string | undefined;
  return {
    name: "t3code:install-identity-branding",
    enforce: "post",
    configResolved(config) {
      outDir = NodePath.resolve(config.root, config.build.outDir);
    },
    transform(code, id) {
      if (id.startsWith("\0") || id.includes("/node_modules/") || !APP_MODULE.test(id)) {
        return null;
      }
      const branded = brandText(code);
      // Same-length names keep every column in place, so the existing source map still holds.
      return branded === code ? null : { code: branded, map: null };
    },
    transformIndexHtml: {
      order: "post",
      handler: (html) => brandText(html),
    },
    // Public files are copied as they are; the install name lives in the web manifest.
    closeBundle() {
      const manifest = outDir && NodePath.join(outDir, "manifest.webmanifest");
      if (!manifest || !NodeFS.existsSync(manifest)) return;
      NodeFS.writeFileSync(manifest, brandText(NodeFS.readFileSync(manifest, "utf8")));
    },
  };
}
