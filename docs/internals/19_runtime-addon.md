# Runtime add-on

The public TruHub build carries no extension. People allowed to use Work get it as a signed add-on
that the server downloads, verifies and installs after it starts. An add-on is an extension in the
[build-time slot](18_extension-slot.md)'s layout and API, shipped apart from the app. There is one
add-on, Work, from one place: no marketplace, no third-party code, no sandbox. It runs with the
server's and the web app's full privileges, so its integrity is the whole defence.

## Boundaries

- **One registry.** `installedExtension()` in `packages/contracts/src/extension.ts` is filled once,
  by the build-time slot at import or by the add-on loader after it has verified and registered an
  add-on. RPC scopes, `isExtensionRpcMethod`, `withExtensionRpcs`, the capabilities listing and the
  web's mode all read it when they run. Never copy it at import.
- **The host owns shared modules.** `ADDON_HOST_MODULES` in `packages/contracts/src/addon.ts` is the
  allowlist. The add-on build keeps exactly those specifiers out of its bundle and rewrites each into
  a read of the host's module map; the server and web publish their own instances
  (`extensions/addon/hostModules.ts` on each side, tested to match the list and the host's own
  modules). Everything else is bundled. An import of a host package outside the list fails the add-on
  build: a second copy of `effect` or `react` silently breaks services and context. Growing the list
  needs a TruHub release.
- **Exact pairing.** An add-on is built from the release's commit for one TruHub version and the
  current `EXTENSION_API_VERSION`, and loads into that version only. The web loads the add-on only
  from a server of its own version.
- **Signed, then checked.** The manifest lists every file's SHA-256 and is signed with Ed25519 over
  its exact bytes. The public key is compiled in from `TRUHUB_ADDON_PUBLIC_KEY`; a build without one
  loads no add-on. The server checks the signature, the pairing, the file list and every hash before
  it caches the files, again before it imports them, and imports the verified bytes themselves (a
  `data:` module), so nothing is read between check and import.
- **Access.** Downloads use the Work feed token (`WorkUpdateToken`). The token goes to TruSphere
  only; its redirect to storage is followed without it. Refused access loads nothing and removes the
  cached copy. Offline, or when the channel's copy is refused, the last verified copy for this
  version loads.
- **Failure.** Download, verification, import or registration failing leaves TruHub running without
  the add-on and logs why. Nothing in the loader fails the server.

## Files

`server.js` and `web.js` each bundle the extension's contracts and export `extensionContracts` with
the registration function. There is no separate `contracts.js`: a second copy of the contracts would
hold its own schema classes, and Effect refuses to encode one copy's errors with the other's
schemas. `web.css` holds the Tailwind utilities the add-on uses, compiled against the web app's
theme by reference, without base or theme layers, since the app's own stylesheet never saw the
add-on's class names.

The channel serves `work-addon/<truhubVersion>/{manifest.json, manifest.sig, server.js, web.js, web.css}`.
The cache is `<userdata>/addons/<id>/<truhubVersion>/`, replaced in one rename.

## Installing after startup

The socket groups and MCP tools were static; they now take a late extension:

- **Server sockets.** Each connection builds its RPC group and handlers when it opens, adding a late
  add-on's RPCs. A socket opened before the add-on installed is closed once it does, so the client
  reconnects with a config that names the add-on and a group that serves it.
- **Client sockets.** A socket's RPC client is made before the web can load the add-on. Its
  `ext.<id>.*` calls go through a second RPC client for the add-on's group on the same socket
  (`withLateExtensionRpcs`).
- **Agent tools.** They register with the MCP server when the add-on installs. Agent sessions that
  listed tools before then see them in their next session.
- **Web.** When the primary environment's server reports an extension the app does not have, the app
  fetches `web.js` and `web.css` from that server's `/api/trucode/addon/` route (signed-in clients
  only; the route serves the bytes verified at install), imports the module from a `blob:` URL, which
  the desktop's script policy allows, and collects it. The mode appears without a restart.
- **Updates.** A newer add-on build for the same version is cached on the next start and runs from
  the start after that, as an app update does. Clients pick it up on reconnect.

## Building one

`node scripts/build-addon.ts --extension-dir <dir> --out <dir> --sign` from a checkout of the
release's commit, with the release's `APP_VERSION` (or `--truhub-version`) and the private key in
`TRUHUB_ADDON_PRIVATE_KEY`. `keygen` prints a new key pair. `AddonLoader.test.ts` builds the example
extension, serves it from a fake channel and checks its RPC, agent tool and web files through this
path; `webAddon.test.ts` loads its web module as the app does.
