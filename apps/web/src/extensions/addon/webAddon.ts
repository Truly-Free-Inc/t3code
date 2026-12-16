/**
 * Loads the runtime add-on's web module (docs/internals/19_runtime-addon.md) once the primary
 * environment's server reports it runs the add-on. The server verified the add-on's signature and
 * hashes before installing it and serves exactly those bytes; this app trusts its own server, as it
 * does for every other module it runs.
 */
import { addonWebRoute, installExtension, installedExtension } from "@t3tools/contracts";
import type { ExtensionContracts } from "@t3tools/extension-api";
import type { RegisterWebExtension } from "@t3tools/extension-api/web";

import { APP_VERSION } from "../../branding";
import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { isSameOriginBrowserPrimary } from "../../environments/primary/httpLayer";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import {
  collectWebExtension,
  installWebExtension,
  type WebExtension,
  webExtension,
} from "../webExtension";
import { publishWebHostModules } from "./hostModules";

export interface WebAddonModule {
  readonly extensionContracts: ExtensionContracts;
  readonly registerWebExtension: RegisterWebExtension;
}

/** The add-on's web module checked against the id the server reports; throws otherwise. */
export function webAddonExtension(
  id: string,
  module: Readonly<Record<string, unknown>>,
): {
  readonly contracts: ExtensionContracts;
  readonly extension: WebExtension;
} {
  const contracts = module.extensionContracts as ExtensionContracts | undefined;
  const register = module.registerWebExtension as RegisterWebExtension | undefined;
  if (contracts?.id !== id || typeof register !== "function") {
    throw new Error(`The ${id} add-on's web module does not export that extension.`);
  }
  return { contracts, extension: collectWebExtension(id, register) };
}

async function fetchAddonFile(file: "web.js" | "web.css"): Promise<string> {
  const url = resolvePrimaryEnvironmentHttpUrl(addonWebRoute(file));
  const sameOrigin = isSameOriginBrowserPrimary();
  const bearer = sameOrigin ? null : await readDesktopPrimaryBearerToken();
  const response = await fetch(url, {
    credentials: sameOrigin ? "include" : "omit",
    cache: "no-store",
    ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
  });
  if (!response.ok) throw new Error(`The add-on's ${file} answered ${response.status}.`);
  return response.text();
}

/** Imports module code the server verified. Blob URLs keep it off any cache and out of history. */
async function importModuleText(code: string): Promise<Readonly<Record<string, unknown>>> {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return (await import(/* @vite-ignore */ url)) as Readonly<Record<string, unknown>>;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function addStyles(id: string, css: string) {
  if (css.trim() === "" || typeof document === "undefined") return;
  const style = document.createElement("style");
  style.dataset.truhubAddon = id;
  style.textContent = css;
  document.head.append(style);
}

let loading: { readonly id: string; readonly done: Promise<void> } | null = null;

/**
 * Loads add-on `id` from the primary environment's server, once. Only for a server of this app's
 * exact version: an add-on is built against one version of the web app as well as the server.
 */
export function loadWebAddon(id: string, serverVersion: string): Promise<void> {
  if (webExtension() !== null || serverVersion !== APP_VERSION) return Promise.resolve();
  if (loading?.id === id) return loading.done;
  const done = (async () => {
    const [code, css] = await Promise.all([fetchAddonFile("web.js"), fetchAddonFile("web.css")]);
    publishWebHostModules();
    const { contracts, extension } = webAddonExtension(id, await importModuleText(code));
    if (installedExtension() === null) installExtension(contracts);
    addStyles(id, css);
    installWebExtension(extension);
  })().catch((error: unknown) => {
    console.error(`The ${id} add-on could not be loaded; continuing without it.`, error);
    // A later reconnect may try again.
    loading = null;
  });
  loading = { id, done };
  return done;
}
