import { useAtomValue } from "@effect/atom-react";
import { ExtensionHostContext, type ExtensionHost } from "@t3tools/extension-api/web";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { useLocale } from "gt-react";
import { useEffect, type ReactNode } from "react";

import { openTargetBeside } from "../components/split/openInSplit";
import { hrefToPaneTarget } from "../components/split/paneTargets";
import { usePrimaryEnvironmentId } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { loadWebAddon } from "./addon/webAddon";
import { createExtensionHost } from "./extensionHost";
import { useWebExtension, type WebExtension } from "./webExtension";

/** The control that connects this server to the remote its signed client calls. */
export const SIGN_IN_PATH = "/settings/messaging#trusphere-connection";

const hosts = new Map<string, ExtensionHost>();

function hostFor(
  router: AnyRouter,
  extension: WebExtension | null,
  environmentId: string | null,
  locale: string,
) {
  if (extension === null) return null;
  const key = `${extension.id}\u0000${environmentId ?? ""}\u0000${locale}`;
  let host = hosts.get(key);
  if (host === undefined) {
    const navigate = (path: string) => router.history.push(path);
    host = createExtensionHost({
      extension,
      environmentId: environmentId as never,
      locale,
      navigation: {
        navigate,
        openInPane: (path) => {
          const target = hrefToPaneTarget(path);
          if (target === null || !openTargetBeside(target)) navigate(path);
        },
        openSignIn: () => navigate(SIGN_IN_PATH),
      },
    });
    hosts.set(key, host);
  }
  return host;
}

/**
 * Whether the app has the extension and the primary environment's server runs it too. When that
 * server runs an add-on this app does not have yet, this loads the add-on's web module from it.
 */
export function useExtensionAvailable(): boolean {
  const extension = useWebExtension();
  const environmentId = usePrimaryEnvironmentId();
  const advertised = useAtomValue(environmentPresentations.serverConfigsAtom, (configs) => {
    const environment =
      environmentId === null ? undefined : configs.get(environmentId)?.environment;
    const id = environment?.capabilities.extensions?.[0];
    return id === undefined ? null : `${id}\u0000${environment?.serverVersion ?? ""}`;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches the add-on from the server, an external system, when the server starts advertising one.
  useEffect(() => {
    if (advertised === null || extension !== null) return;
    const [id = "", serverVersion = ""] = advertised.split("\u0000");
    void loadWebAddon(id, serverVersion);
  }, [advertised, extension]);
  return extension !== null && advertised?.split("\u0000")[0] === extension.id;
}

/** Gives extension components the app's side of their hooks. */
export function ExtensionHostProvider({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const extension = useWebExtension();
  const environmentId = usePrimaryEnvironmentId();
  const locale = useLocale();
  const host = hostFor(router, extension, environmentId, locale);
  if (host === null) return children;
  return <ExtensionHostContext value={host}>{children}</ExtensionHostContext>;
}
