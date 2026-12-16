# Runtime add-on

The public TruHub build carries no extension. People allowed to use Work get it as a signed add-on
that the server downloads, verifies and installs after it starts. An add-on is an extension in the
[build-time slot](18_extension-slot.md)'s layout and API, shipped apart from the app. There is one
add-on, Work, from one place: no marketplace, no third-party code, no sandbox. It runs with the
server's and the web app's full privileges, so its integrity is the whole defence.

## Boundaries

- **One registry.** `installedExtension()` in `packages/contracts/src/extension.ts` is filled once,
  by the build-time slot at import or by an add-on host after it has verified and registered an
  add-on. Only the hosts write it, through `@t3tools/contracts/extensionHost`; tests reset it through
  `@t3tools/contracts/testing/extension`. RPC scopes, `isExtensionRpcMethod`, `withExtensionRpcs`,
  the capabilities listing and the web's mode all read it when they run. Never copy it at import.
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
- **Signed, then checked, on both sides.** The manifest lists every file's SHA-256 and is signed
  with Ed25519 over its exact bytes. The server and web builds compile in the same public key from
  `TRUHUB_ADDON_PUBLIC_KEY`; a build without one loads no add-on. The server checks the signature,
  the pairing, the file list and every hash before it caches the files, again before it imports
  them, and imports the verified bytes themselves (a `data:` module). The renderer does not trust its
  server either: it fetches the manifest, signature, `web.js` and `web.css` of the generation the
  server advertises (by manifest SHA-256), checks all of it with WebCrypto, and imports the checked
  bytes as a `blob:` module. A compromised or impersonated backend can withhold Work, never run code.
- **No replay.** `<userdata>/addons/<id>/state.json`, outside the replaceable cache, keeps the highest
  accepted `addonVersion` and its manifest digest per app version. A lower version, or other bytes at
  the same version, is refused from the channel and from the cache. Versions order by semver, then
  by build metadata (`0.4.0+2` after `0.4.0+1`). **To roll back, publish the old code under a higher
  `addonVersion`**; republishing an older one is refused by every client that saw the newer.
- **Access.** Downloads use the Work feed token (`WorkUpdateToken`), whose feed URL must be on the
  origin of the TruSphere that issued it; add-on URLs are built on that origin, and the redirect to
  storage is followed without the token. TruSphere's answers are read as the desktop's Work feed
  reads them (`DesktopWorkUpdateFeed`): a 403 from the token route or the feed is a refusal; a 401
  asks for a new token once and is a refusal if it repeats; a 404 from the feed is "not published";
  network errors and 5xx are an outage; and any failure from the storage host is an outage, never a
  refusal. Only a refusal deletes the cache: every app version's, keeping the replay floor.
- **The bound person.** Work acts as the TruSphere person bound to this server. `state.json` records
  a fingerprint of the binding the cache was granted to (`KevBinding.account`); with no binding, or
  another one, the cache does not load. Access is checked again every 6 hours and within a minute
  of the binding changing. A refusal or a lost binding turns the running add-on off: its RPCs and
  agent tools refuse, the capability disappears so clients hide Work, and the web route serves
  nothing. Modules cannot be unloaded, so its code stays in memory until restart; nothing loads at
  the next start. A new grant turns it back on, or installs it, without a restart. Only an
  owner-level session (`settings:write`) may call its RPCs or fetch its files: never a guest, paired
  read-only client or other narrowed session.
- **Bounded.** Downloads stream with per-file caps (manifest 64 KiB, signature 1 KiB, others
  32 MiB) under one deadline for the whole download; cached files must be regular files, not links,
  within the same caps.
- **Failure.** Download, verification, import or registration failing leaves TruHub running without
  the add-on and logs why. Nothing in the loader fails the server. A failed registration's fibers
  are closed with it.

## Files

`server.js` and `web.js` each bundle the extension's contracts and export `extensionContracts` with
the registration function. There is no separate `contracts.js`: a second copy of the contracts would
hold its own schema classes, and Effect refuses to encode one copy's errors with the other's
schemas. `web.css` holds the Tailwind utilities the add-on uses, compiled against the web app's
theme by reference, without base or theme layers, since the app's own stylesheet never saw the
add-on's class names.

The channel serves `work-addon/<truhubVersion>/{manifest.json, manifest.sig, server.js, web.js, web.css}`.
The cache keeps immutable generations, `<userdata>/addons/<id>/<truhubVersion>/<manifest sha256>/`,
and a `current` file naming one, replaced by an atomic rename. Startup removes staging and
generations `current` does not name.

## Installing after startup

The socket groups and MCP tools were static; they now take a late extension:

- **Server sockets.** Each connection takes one snapshot of the host when it opens and builds its
  RPC group and handlers from it. When the host changes (an add-on installs, access is lost or
  regained) every socket opened on an older snapshot closes, even if the change happened before it
  waited, so the client reconnects with a config and a group that agree.
- **Client sockets.** A socket's RPC client is made before the web can load the add-on. Its
  `ext.<id>.*` calls go through a second RPC client for the add-on's group on the same socket
  (`withLateExtensionRpcs`).
- **Agent tools.** They register with the MCP server when the add-on installs. Agent sessions that
  listed tools before then see them in their next session.
- **Web.** When the primary environment's server advertises an add-on (`capabilities.addon`: id,
  manifest SHA-256, app version), the app fetches that generation's files from
  `/api/trucode/addon/<sha256>/` on that server, with redirects refused, verifies them as above and
  imports `web.js` from a `blob:` URL. The desktop's `script-src` allows `blob:` for this alone: a
  blob holds exactly the verified bytes, where loading from the server's URL would need the server's
  origin (unknown at build time) in `script-src` and would fetch again after the check. Its
  `connect-src` was already open to any http(s) origin, for user-configured environments; the add-on
  needs nothing more. The renderer remembers which generation it runs and reloads when the server
  advertises another. A saved Work section reopens once Work loads, unless the person moved on.
- **Updates.** A newer add-on build for the same version is cached when access is next checked and
  runs from the next start, as an app update does. Clients reload into it once the server runs it.

## Building one

`node scripts/build-addon.ts --extension-dir <dir> --out <dir> --sign` from a checkout of the
release's commit, with the release's `APP_VERSION` (or `--truhub-version`) and the private key in
`TRUHUB_ADDON_PRIVATE_KEY`. `keygen` prints a new key pair. `AddonLoader.test.ts` builds the example
extension, serves it from a fake channel and checks its RPC, agent tool and web files through this
path; `webAddon.test.ts` loads its web module as the app does.
