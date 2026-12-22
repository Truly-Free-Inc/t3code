# Studio

Studio embeds the web builds of storytold's Craft apps (PhotoCraft, VectorCraft, FigCraft,
FilmCraft, SoundCraft; Apache-2.0 and MIT) as a surface beside a thread and in a dedicated
`/studio` window. The server-scoped Labs setting `studioEnabled` (off by default) gates all of it:
the surface, the RPCs, the agent tools and the routing guidance agents get. The install RPC refuses
while it is off. The app route does not read the setting: it keeps serving builds already
installed, which is harmless because they are public files.

## Where the apps come from

- **One mirror, pinned builds.** Builds come from our public mirror `Truly-Free-Inc/hub-studio`:
  release `<app>-v<version>`, asset `<app>-web-<version>.zip`. Each app's version is pinned in the
  catalog in [studio.ts](../../packages/contracts/src/studio.ts); a Hub release decides which build
  every server runs, never upstream. The mirror is public so the server downloads without
  credentials.
- **Mirror zips are not always upstream's bytes.** A zip may be repackaged to fix a build, as
  PhotoCraft 0.24.6 was for its snippets path. Don't "restore" a pin to upstream's asset without
  checking why the mirror differs. A future sync bot vets upstream releases and bumps pins; until
  then, a bump is a reviewed catalog change plus a mirror release.
- **Download on first open, never from the public route.** The first open of an app is an
  authenticated RPC that downloads and unpacks the pinned build into the server's state directory
  ([StudioBundles.ts](../../apps/server/src/studio/StudioBundles.ts)). The app route serves only
  files of a build that finished installing at the pinned version, so an unauthenticated request
  can never start a download or reach an older build.

## Isolation

Craft code, and every document it parses, is untrusted. SECURITY.md's row for preview pages and
renders applies: it must never run script in the Hub's origin or reach Electron IPC. So every response of the app
route, whatever its file type and including 404s, carries CSP `sandbox`
([StudioHttp.ts](../../apps/server/src/studio/StudioHttp.ts)), and the Hub's iframe repeats the
same flags as its `sandbox` attribute. A page gets an opaque origin with no access to the Hub's
origin, session or desktop bridge, whether it is framed in the Hub, opened directly, or a file
(an SVG, `INDEX.HTML` on a case-insensitive disk) the frame was navigated to.

What that costs, and the traps it sets:

- **Upstream's host bridge can't work.** Craft's `?host=parent` mode expects a same-origin parent.
  The server rewrites each `index.html` into page-host mode (`data-host="page"`) and injects a
  relay script ([studioRelay.ts](../../apps/server/src/studio/studioRelay.ts)) that forwards the
  canvas `CustomEvent`s and `window.<app>.request` calls over `postMessage`. If an upstream build
  changes its canvas id or drops `</body>`, the rewrite refuses and the route answers 404 rather
  than serving an app with no bridge.
- **Origins don't identify the frame.** Messages from the app arrive with origin `"null"`, and the
  Hub must post to it with target `"*"`. The Hub accepts a message only when its `source` is its
  own iframe's `contentWindow` and it carries the nonce the Hub put in the frame URL's fragment
  (`#studio-nonce=`), since the frame can be navigated to a page that is not the app
  ([studioHost.ts](../../apps/web/src/components/studio/studioHost.ts)); the relay accepts only
  its parent, from the Hub origin named in `?hub=`. Never relax either check to an origin test.
- **A reload is announced by the relay, not by `load`.** The relay posts `hello` first, and the
  Hub resets the frame's connection there; a reloaded app can be `ready` before the frame's `load`
  event fires. A page that loads without a `hello` is reset at `load`, so the document and
  sign-in are not sent to it again ([studioFrameSession.ts](../../apps/web/src/components/studio/studioFrameSession.ts)).
- **No storage.** An opaque origin has no `localStorage` or IndexedDB, so app preferences reset
  each time an app loads. Don't try to fix this by dropping the sandbox or adding
  `allow-same-origin`.
- **Cross-origin assets.** The sandboxed page's module, wasm and worker fetches are cross-origin
  to the server, so app files carry `Access-Control-Allow-Origin: *`. That is safe only because
  the route serves public builds and nothing tied to a session; keep it that way.

## Surface lifetime

The Studio tab stays mounted while another right-panel tab is selected, the way recent Office
documents are kept, because remounting reloads a multi-hundred-megabyte WASM app and loses unsaved
work. Popping out to the dedicated `/studio` window starts a fresh app instance (a separate page
with its own client); nothing moves across, so save before popping out. The chosen app is
remembered per thread; the open document is not
([studioStore.ts](../../apps/web/src/components/studio/studioStore.ts)).
That page skips the services that must run once per app (hosted browsers, agent-opened previews,
notifications, app-wide notices, composer-draft writers, migrations), decided once from its launch
URL with `isStudioWindowPage`: the draft store is persisted but not synced between windows, so a
second writer overwrites the main window's drafts. Gate any new one the same way in
[appInit.tsx](../../apps/web/src/appInit.tsx) or [AppRoot.tsx](../../apps/web/src/AppRoot.tsx).
On desktop its preload reports the `studio` window slot, so it keeps its own split layout.

## Saves

A Save arrives in the browser as bytes. The client trades a write it is allowed to make (the
filesystem write scope, checked on the RPC) for a signed URL that expires in minutes and is bound
to one workspace path and an exact size, then posts the bytes there
([StudioSave.ts](../../apps/server/src/studio/StudioSave.ts)). The write goes through
`WorkspaceFileSystem.writeBinaryFile`, so it gets the same workspace checks as a text save.
Large documents never travel over the WebSocket. Saves stop at 512 MB, and at 50 MB unless the
request arrives on a direct route (`isDirectRouteRequest`: LAN or Tailscale, not T3 Connect or a
public proxy), because a relay or tunnel has its own body limit.

## Agent control

The apps run only in a browser, so agent control runs in a client, not the server. The server's
`StudioAutomationBroker`
([StudioAutomationBroker.ts](../../apps/server/src/studio/StudioAutomationBroker.ts)) routes an
agent's request to a connected Hub window with Studio on, preferring the window that shows Studio
for the caller's thread, and that window executes it through the relay. Every such window connects
as a host even when it isn't showing Studio, so an agent can ask one to open it. With no Hub window
open, agents can't drive Studio, and the error says so.

A window connects to every environment with Studio on, but each Studio answers only one: a panel
its thread's environment, the dedicated window the environment it was opened for. An agent opens
only workspace-relative paths, checked in both the tool and the window, because the document is
read through an asset that also takes absolute paths.

Capabilities differ by app and version: some builds take the files bridge (open and save project
files), some expose the page API (`window.<app>`, which agents drive), some both. Hosts report what
the open app actually answered (`files`, `api` in `StudioHostStatus`), and what agents are told
should come from that report. Never assume a capability from the app's name.

`studio_run_command` is an exception to the MCP house standard's REVIEW-08: it has no
confirmation step and no idempotency key. The commands are live edits in an app the user is
watching, with the app's own undo, so whether a save, export or close is appropriate is left to
the agent. Its annotations say so honestly (`destructiveHint: true`, `idempotentHint: false`), and
a timed-out call says it may still have run. Decided by the product owner on 2026-12-22.

A batch (`commands`) runs server-side, one broker request per item, against one deadline that
leaves room inside the tool's audit timeout, so the agent always gets the counts back rather than a
bare timeout. `appId` on a command is checked by the broker against the window it actually routes
to, before sending. Don't move that check into the tool by matching `hosts`: it can pass while the
request goes to another window.

Writes to the project are the exception to that exception: every Save As, export or write to a
new name asks the user each time, including files an agent saves with `studio_run_command`'s
`saveTo`. The apps have no file system, so `saveTo` takes the file a command returns
as `dataBase64` and the window that ran it writes it through the same
confirm-and-signed-save flow as the app's own exports (`registerStudioFileWriter` in
[studioConnections.ts](../../apps/web/src/components/studio/studioConnections.ts)). The bytes stay
in the window; the agent gets a marker and the outcome. If the call has timed out by the time the
user answers, nothing is written.

## FigCraft sign-in

The company fork of FigCraft signs in to the company FigCraft server. The Hub gets its credential
through TruSphere, using the server's Team Relay binding, and hands it to the app over the relay
(`studio.figcraftSession`, then the `sign-in` relay message). Only the company build (a `-tf.` version, `studioAppSignsIn`) gets
the token; until it is mirrored, the catalog pins upstream FigCraft, which is never signed in.
