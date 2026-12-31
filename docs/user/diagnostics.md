# Maintenance, power, and diagnostics

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its thread.
- **Memory monitor**: Off by default. Choose **Warn agents** to warn a thread when its test run, build, or dev server uses or grows RAM quickly (and escalate to Tandem when machine pressure is serious), or **Warn and limit** to also stop the heaviest test run, build, or dev server automatically under critical memory pressure. Other agent processes, such as MCP servers, are never stopped automatically. Only processes started by T3 Code's agents are ever stopped. Hover or click a thread's sidebar caution icon to see what is using memory and stop the run directly; agents can also call `memory_inspect_host` and `memory_stop_run`.
- **Queue heavy runs** (off by default, macOS only): Tests, checks, type checks, builds, and installs that agents start take turns across all threads. How many run at once depends on the free memory and the number of CPU cores. A command that has to wait is paused right after it starts and continues by itself, oldest first; after 20 seconds its thread gets a note that says so. Commands you run in a terminal, dev servers, and other apps are never paused.
- **Continue threads after restarts**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-threads-after-restarts)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## Inspect local trace files (`t3 trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
t3 trace summary                    # Top 25 busiest spans
t3 trace summary --since 30m        # Spans ended in the last 30 minutes
t3 trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.

## Triage an issue

Open the command palette (`Cmd/Ctrl+K`) → **Triage an issue**. Describe the problem in the new thread. The agent can inspect local logs and draft a bug report. Check for private details before sharing.

If the app won't start or in-app triage fails, run:

```sh
npx t3 triage
# Or choose a specific CLI agent and model:
npx t3 triage --agent codex --model <model-id>
npx t3 triage --agent antigravity
```

Supports Claude Code, Codex, and standalone Antigravity (`agy` on `PATH` with its own sign-in; T3's managed ACP runtime does not include the standalone terminal CLI).
