/**
 * Loads the runtime add-on's web module (docs/internals/19_runtime-addon.md) once the primary
 * environment's server reports it runs the add-on. The renderer runs nothing it has not checked
 * itself: the signed manifest the server advertised by digest, its signature with the key compiled
 * into this build, and the hashes of `web.js` and `web.css`.
 */
import {
  addonWebRoute,
  installedExtension,
  verifyAddonWebFiles,
  type AddonWebFile,
} from "@t3tools/contracts";
import { installAddonExtension } from "@t3tools/contracts/extensionHost";
import { EXTENSION_API_VERSION, type ExtensionContracts } from "@t3tools/extension-api";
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

// Set by apps/web/vite.config.ts from TRUHUB_ADDON_PUBLIC_KEY, the key the server checks with.
declare const __TRUHUB_ADDON_PUBLIC_KEY__: string | undefined;
const ADDON_PUBLIC_KEY =
  typeof __TRUHUB_ADDON_PUBLIC_KEY__ === "string" ? __TRUHUB_ADDON_PUBLIC_KEY__.trim() : "";

/** The add-on a server reports in its capabilities. */
export interface AdvertisedAddon {
  readonly id: string;
  readonly manifestSha256: string;
  readonly truhubVersion: string;
}

export interface WebAddonFiles {
  readonly manifest: Uint8Array;
  readonly signature: Uint8Array;
  readonly webJs: Uint8Array;
  readonly webCss: Uint8Array;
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

/**
 * The add-on's web files, checked before anything runs: the manifest is the one advertised, signed
 * by `publicKey`, built for this app's version and extension API, and lists these exact files.
 */
export async function verifyWebAddon(
  advertised: AdvertisedAddon,
  files: WebAddonFiles,
  publicKey: string = ADDON_PUBLIC_KEY,
  appVersion: string = APP_VERSION,
): Promise<void> {
  if (publicKey === "") throw new Error("This build has no add-on key.");
  if (advertised.truhubVersion !== appVersion) {
    throw new Error(`The add-on is for TruHub ${advertised.truhubVersion}, not ${appVersion}.`);
  }
  const checked = await verifyAddonWebFiles({
    manifestSha256: advertised.manifestSha256,
    ...files,
    expected: {
      id: advertised.id,
      truhubVersion: appVersion,
      apiVersion: EXTENSION_API_VERSION,
      publicKey,
    },
  });
  if (!checked.ok) {
    throw new Error(`The add-on's web files were refused: ${checked.reason} ${checked.detail}`);
  }
}

/**
 * Fetches one file of the advertised generation from `baseUrl`, the primary backend: never through
 * a redirect, and never from another origin.
 */
export async function fetchAddonFile(
  baseUrl: string,
  manifestSha256: string,
  file: AddonWebFile,
  init: RequestInit,
): Promise<Uint8Array> {
  const url = new URL(addonWebRoute(manifestSha256, file), baseUrl);
  const origin = new URL(baseUrl).origin;
  if (url.origin !== origin) throw new Error(`The add-on's ${file} is not on its server.`);
  const response = await fetch(url, { ...init, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error(`The add-on's ${file} answered ${response.status}.`);
  if (response.url !== "" && new URL(response.url).origin !== origin) {
    throw new Error(`The add-on's ${file} came from another origin.`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function fetchAddonFiles(manifestSha256: string): Promise<WebAddonFiles> {
  const baseUrl = resolvePrimaryEnvironmentHttpUrl("/");
  const sameOrigin = isSameOriginBrowserPrimary();
  const bearer = sameOrigin ? null : await readDesktopPrimaryBearerToken();
  const init: RequestInit = {
    credentials: sameOrigin ? "include" : "omit",
    ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
  };
  const get = (file: AddonWebFile) => fetchAddonFile(baseUrl, manifestSha256, file, init);
  const [manifest, signature, webJs, webCss] = await Promise.all([
    get("manifest.json"),
    get("manifest.sig"),
    get("web.js"),
    get("web.css"),
  ]);
  return { manifest, signature, webJs, webCss };
}

/** Imports verified module bytes. A blob URL runs exactly these bytes, off any cache. */
async function importModuleBytes(code: Uint8Array): Promise<Readonly<Record<string, unknown>>> {
  const url = URL.createObjectURL(new Blob([new Uint8Array(code)], { type: "text/javascript" }));
  try {
    return (await import(/* @vite-ignore */ url)) as Readonly<Record<string, unknown>>;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function addStyles(id: string, css: Uint8Array) {
  const text = new TextDecoder().decode(css);
  if (text.trim() === "" || typeof document === "undefined") return;
  const style = document.createElement("style");
  style.dataset.truhubAddon = id;
  style.textContent = text;
  document.head.append(style);
}

let loaded: string | null = null;
let loading: { readonly manifestSha256: string; readonly done: Promise<void> } | null = null;

/** The digest of the add-on generation this renderer runs, or null. */
export const loadedWebAddonDigest = (): string | null => loaded;

/**
 * Loads `advertised` from the primary environment's server, once per generation. Only for a server
 * of this app's exact version. Another generation than the one running needs a fresh renderer:
 * modules cannot be unloaded, so the page reloads.
 */
export function loadWebAddon(advertised: AdvertisedAddon, serverVersion: string): Promise<void> {
  if (serverVersion !== APP_VERSION || advertised.truhubVersion !== APP_VERSION) {
    return Promise.resolve();
  }
  if (loaded === advertised.manifestSha256) return Promise.resolve();
  if (loaded !== null) {
    window.location.reload();
    return Promise.resolve();
  }
  if (webExtension() !== null) return Promise.resolve();
  if (loading?.manifestSha256 === advertised.manifestSha256) return loading.done;
  const done = (async () => {
    const files = await fetchAddonFiles(advertised.manifestSha256);
    await verifyWebAddon(advertised, files);
    publishWebHostModules();
    const { contracts, extension } = webAddonExtension(
      advertised.id,
      await importModuleBytes(files.webJs),
    );
    if (installedExtension() === null) {
      installAddonExtension(contracts, {
        manifestSha256: advertised.manifestSha256,
        truhubVersion: advertised.truhubVersion,
      });
    }
    addStyles(advertised.id, files.webCss);
    loaded = advertised.manifestSha256;
    installWebExtension(extension);
  })().catch((error: unknown) => {
    console.error(`The ${advertised.id} add-on could not be loaded; continuing without it.`, error);
    // A later reconnect may try again.
    loading = null;
  });
  loading = { manifestSha256: advertised.manifestSha256, done };
  return done;
}
