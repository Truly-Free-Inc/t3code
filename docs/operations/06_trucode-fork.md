# TruCode fork

TruCode is Truly Free's unofficial fork of the T3 Code source. It runs on the same machine as the official T3 Code without either install touching the other's state.

## What keeps the installs apart

Every name both builds would otherwise share comes from [`packages/shared/src/installIdentity.ts`](../../packages/shared/src/installIdentity.ts): the home folder (`~/.trucode`), the CLI (`trucode`), the desktop app's name, bundle id and Electron profile, the `trucode://` URL scheme, the background service label, the default port (4773), and the release repository. To change one of them, change it there.

The `T3CODE_*` environment variables keep their upstream names and still override those defaults. For example, `T3CODE_HOME` picks the home folder. Do not export `T3CODE_HOME` in a shell profile: both installs read it.

Telemetry stays off unless `T3CODE_TELEMETRY_KEY` is set. Upstream's key would send the fork's events to T3's analytics.

These are shared on purpose: provider CLI logins and settings (`~/.claude`, `~/.codex` and so on, which T3 reads but never writes), and repo-local files such as `t3.json` and `.t3/`.

## Database migrations

Upstream numbers its migrations one after another, and the migrator skips every id up to the highest one it has recorded. A fork migration that takes an upstream number silently drops upstream's migration with that number.

Fork migrations go in `apps/server/src/persistence/Migrations/fork/`, numbered from 1, and are listed in `ForkMigrations.ts`. They record to their own `fork_sql_migrations` table and run after upstream's. Never add a fork migration to `Migrations.ts`.

## Mock-based tests

Upstream bans `Layer.mock`, `vi.mock` and `vi.doMock` in tests. The fork's bot suites were written before that rule and are listed in `oxlint-plugin-t3code/fork-mock-soup-allowlist.json`. New fork tests follow upstream's rule. When a listed suite moves to real layers, take it off the list; never add one.

## Daily upstream sync

The Upstream Sync workflow (`.github/workflows/fork-upstream-sync.yml`) merges `pingdotgg/t3code` `main` every morning and opens or updates a PR from `sync/upstream`, so CI checks each sync. You can also run it by hand from the Actions tab.

- It needs the `UPSTREAM_SYNC_TOKEN` repository secret: a fine-grained token for this repository with read and write access to Contents, Pull requests and Workflows. `GITHUB_TOKEN` cannot push upstream's workflow changes, and PRs it opens start no CI.
- Always merge sync PRs with a merge commit. A squash or rebase loses the record that upstream was merged, and the next sync then conflicts with itself.
- When the merge conflicts, the run fails, and its summary lists the files and the commands to resolve them locally.

Keep fork changes in new files where possible. Every line changed in an upstream file is a line a sync can conflict on.
