# TruCode fork

TruCode is Truly Free's unofficial fork of the T3 Code source. It runs on the same machine as the official T3 Code without either install touching the other's state.

## What keeps the installs apart

Every name both builds would otherwise share comes from [`packages/shared/src/installIdentity.ts`](../../packages/shared/src/installIdentity.ts): the home folder (`~/.trucode`), the CLI (`trucode`), the desktop app's name, bundle id and Electron profile, the `trucode://` URL scheme, the background service label, the default port (4773), and the release repository. To change one of them, change it there.

The `T3CODE_*` environment variables keep their upstream names and still override those defaults. For example, `T3CODE_HOME` picks the home folder. Do not export `T3CODE_HOME` in a shell profile: both installs read it.

Telemetry stays off unless `T3CODE_TELEMETRY_KEY` is set. Upstream's key would send the fork's events to T3's analytics. `collectsUsageData` in the identity hides the usage-data notice on the welcome screen; set it to true if the fork ever ships a key.

These are shared on purpose: provider CLI logins and settings (`~/.claude`, `~/.codex` and so on, which T3 reads but never writes), and repo-local files such as `t3.json` and `.t3/`.

## The product name

Upstream's copy says "T3 Code". Don't edit it: every edited string conflicts with the daily sync and needs new translations. The name is swapped when the app is built or shown instead, by `brandText` in the identity module:

- The web app (and the desktop window, which runs it) is rewritten at build time by `apps/web/vite/installIdentityBranding.ts`. It runs after GT has hashed each message, so every language keeps its translations.
- The desktop's own menus and dialogs go through `m` in `apps/desktop/src/i18n/messages.ts`, which renames what it returns. Plain strings in the desktop main process that skip `m`, mostly error text, still say T3 Code.
- Server messages, the CLI and the mobile app are not renamed.

## App icon

The production icons in `assets/prod/` (and the web copies in `apps/web/public/`) are the Truly Free mark on a blue tile, rendered from `apps/web/public/truly-free-mark.svg` and committed as files. The file names still say `t3-black` so the build scripts need no change. Don't run `vp run icons:export`: it rebuilds those files from upstream's Icon Composer project (`assets/prod/app-icon.icon`) and brings the T3 icon back. If the daily sync changes an icon file, keep ours.

## Bots by default

TruCode turns bots on (`botsEnabled` defaults to true) and gives new bots every trigger and capability, routines included. On boot, once a Claude instance exists, `apps/server/src/bots/ForkDefaultBots.ts` creates a Chief of Staff bot with a `create-bot` skill. It is created once: a row in `fork_seeded_default` keeps it deleted if the user deletes it.

## Database migrations

Upstream numbers its migrations one after another, and the migrator skips every id up to the highest one it has recorded. A fork migration that takes an upstream number silently drops upstream's migration with that number.

Fork migrations go in `apps/server/src/persistence/Migrations/fork/`, numbered from 1, and are listed in `ForkMigrations.ts`. They record to their own `fork_sql_migrations` table and run after upstream's. Never add a fork migration to `Migrations.ts`.

## Mock-based tests

Upstream bans `Layer.mock`, `vi.mock` and `vi.doMock` in tests. The fork's bot suites were written before that rule and are listed in `oxlint-plugin-t3code/fork-mock-soup-allowlist.json`. New fork tests follow upstream's rule. When a listed suite moves to real layers, take it off the list; never add one.

## Releases

Upstream's `release.yml` only runs in pingdotgg/t3code and publishes to T3's npm, Vercel, relay and Discord. TruCode publishes with `fork-release.yml` instead: run **TruCode Release** from the Actions tab on `main` with a version higher than the last release. It builds the Apple silicon Mac app with upstream's `release-desktop.yml` and publishes a GitHub release whose `latest-mac.yml` installed apps update from.

It refuses to publish without Apple signing, because an unsigned Mac app warns on first launch and cannot update itself. Add `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` (plus the `APPLE_TEAM_ID` variable and `MACOS_PROVISIONING_PROFILE` that signing then requires), or tick `allow_unsigned` for a test build.

## Daily upstream sync

The Upstream Sync workflow (`.github/workflows/fork-upstream-sync.yml`) merges `pingdotgg/t3code` `main` every morning and opens or updates a PR from `sync/upstream`, so CI checks each sync. You can also run it by hand from the Actions tab.

- It needs the `UPSTREAM_SYNC_TOKEN` repository secret: a fine-grained token for this repository with read and write access to Contents, Pull requests and Workflows. `GITHUB_TOKEN` cannot push upstream's workflow changes, and PRs it opens start no CI.
- Always merge sync PRs with a merge commit. A squash or rebase loses the record that upstream was merged, and the next sync then conflicts with itself.
- When the merge conflicts, the run fails, and its summary lists the files and the commands to resolve them locally.

Keep fork changes in new files where possible. Every line changed in an upstream file is a line a sync can conflict on.
