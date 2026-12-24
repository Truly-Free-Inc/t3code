# Company apps

The rail can list the company's own web apps. In the desktop app each one opens beside the rail with
its own menus, inside The Hub. In a browser the rail opens it in a new tab, because the apps may
refuse to be framed and their sign-in cookies would not reach a frame. A Labs switch on each device,
`companyAppsEnabled`, turns the list on. The phone apps don't have it yet: the first version is a
desktop pilot.

## Where the list comes from

`TRUCODE_COMPANY_APPS` names the apps when the app is built, the way the Messaging addresses reach a
release ([company-apps-build-defaults.ts](../../scripts/lib/company-apps-build-defaults.ts)). This
repository is public, so the apps' addresses don't belong in it. A build without the variable has no
apps and no switch. The desktop main process gets the same list, because it decides what those apps
may do that other pages may not.

## Hosting

An app is a tab of the desktop's built-in browser that belongs to no thread, so it gets that
browser's Google sign-in, permission prompts, downloads and pop-up handling. Three choices differ
from a thread's browser tab:

- **Its page lives outside the router**
  ([CompanyAppLayer.tsx](../../apps/web/src/components/hub/companyApps/CompanyAppLayer.tsx)). The app's
  route only marks the place to draw it. Electron reloads a webview that moves in the page, and an
  app must keep its unsent work and connections while someone looks at another page.
- **It has its own browser profile**, shared by the company's apps. Signing in to one with Google
  makes the next one quick, clearing the browser's data leaves them signed in, and agents, which
  browse in the ordinary profiles, don't get those sign-ins.
- **It keeps its keys.** A thread's browser tab gives The Hub shortcuts such as Mod+B, which is bold
  in a support app's reply. Here only zoom, find and F6 leave the page.

The server knows nothing about these tabs, so agents can't see or drive them.

## What the desktop does for these apps only

It recognizes them by origin (`isCompanyAppUrl`), never by what the renderer says a tab is.

- **Alerts.** Other pages can't send notifications, because an alert carries The Hub's name. A click
  on one calls `window.focus()`, which can't switch The Hub to another page, so the page's
  JavaScript world reports it and the layer brings the app forward.
- **Blank pop-ups.** A support app opens its phone window blank and then gives it an address, so
  that opening it again finds the running phone. Other pages stay denied: some sign-in libraries
  rely on the refusal.
- **New-tab links** open in the default browser, from the app or its pop-ups. One page shows at a
  time, and loading the link in place could end a call or lose a reply.

## Traps

- **Electron answers `document.visibilityState` in a webview from the window alone.** An app behind
  another page would think someone is looking at it and keep its alerts to itself.
  [guestVisibility.ts](../../apps/desktop/src/preview/guestVisibility.ts) corrects it through a
  message Electron keeps private, so check it after an Electron upgrade: open an app, go to another
  page, and its `document.visibilityState` must be `hidden`.
- **The desktop forgets that a load failed.** `navStatus` turns from `LoadFailed` to `Success` once
  Chromium's blank error page gets a title, so the layer reads failures from the webview's own events.
- **`/apps/<id>` is a utility page, not a section.** Were it recorded as one, Agents would lead back
  to the app instead of the last thread.
