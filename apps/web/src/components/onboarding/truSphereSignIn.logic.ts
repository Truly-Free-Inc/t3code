/**
 * Loopback needs the browser on the server's machine: the desktop app with its own server, or
 * a page served from localhost by that server. Everything else (hosted web, tunnels, another
 * computer's server) gets a one-use code to bring back instead.
 */
export function truSphereSignInTransport(input: {
  readonly isElectron: boolean;
  readonly isPrimaryEnvironment: boolean;
  readonly pageHostname: string;
}): "loopback" | "https_code" {
  if (!input.isPrimaryEnvironment) return "https_code";
  if (input.isElectron) return "loopback";
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(input.pageHostname)
    ? "loopback"
    : "https_code";
}

/** A random id for this page's sign-in, in the shape TruSphere binds a code to. */
export function newClientSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
