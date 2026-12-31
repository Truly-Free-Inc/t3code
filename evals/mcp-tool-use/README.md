# MCP tool use

Check how Claude and Codex use T3 tools in replayed threads. The [runner](run.ts) takes T3's
instructions, tool descriptions and schemas from this checkout. [Templates](#templates) supply
the harness prompt and native tools. A model simulates the shell except in [PR diff cases](#pull-request-diff-cases).

## Run

Run from `evals/` after `vp i` at the repo root. Start without keys or model calls:

```sh
pnpm mcp-tool-use --dry-run --case review-round-uses-thread-send
pnpm mcp-tool-use --context
```

`--dry-run` prints request bodies. Omit `--case` to build all cases for the selected harness.
`--context` reports the size of T3's instructions and schemas.

Live runs cost money. Set up the agent **and** shell model:

- Claude and the default Haiku shell use `ANTHROPIC_API_KEY` in the repo root `.env`.
  Override the Messages API endpoint with `T3CODE_EVAL_ANTHROPIC_URL`.
- Codex uses a [CLIProxyAPI provider](../shared/proxy.ts) in `$CODEX_HOME/config.toml`
  (default `~/.codex/config.toml`). Set `base_url` and `env_key` or `experimental_bearer_token`
  in its provider table. Selection order is `T3CODE_EVAL_MODEL_PROVIDER`, a custom
  `model_provider`, then `vibeproxy`. Use `--shell-model gpt-6.1-terra` for a proxy-only run.
  Keep combined proxy concurrency below 12. The cost estimate excludes proxy charges.

Run the first command before editing and the second afterward. Keep both models and sample
settings the same. Use `--cases mcp-tool-use/cases/<file>.ndjson` for a whole suite.

```sh
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/before
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/after \
  --baseline runs/before/results.jsonl --stop-on-regression
```

Check `summary.md` and `results.jsonl` in each output directory. Errors count toward cost
but drop out of pass rates. By default, two samples run and a split gets a third.
`--stop-on-regression` stops when a case that passed every baseline sample now fails at
least half its samples. `--regression-budget N` tolerates N such cases.

To check grader changes without new calls, run `pnpm mcp-tool-use:regrade runs/before/results.jsonl`.
Regrading reuses saved tool results. Rerun the case if you change the simulated world.
A changed grade on a truncated turn cannot tell you how the turn would have finished.

## Add a case

Follow the [eval workflow](../README.md#add-an-eval). Add a JSON line to the relevant
[case file](cases/). See `McpToolUseCase` in [run.ts](run.ts) for the schema.

- Cite the source and use fictional data. Pair failures (`bad`) with correct behavior
  (`guard`) and ordinary tasks (`control`). Reproduce the failure before fixing it.
- Set both `setup.world.cwd` and `setup.world.files` when the project matters. Otherwise
  the template suggests a T3 checkout and the simulated shell may invent matching files.
- Use `setup.role: "outside-client"` for external MCP clients without T3's instructions.
  An empty prompt resumes a top-level thread after a prior tool result. Side chats and
  subagents need a prompt. Use `resultFile` for a repo-relative fixture.
- `expect.calls` matches partial arguments. Require `success: true` when a failed attempt
  should not count. Use `everyCall` to check every invocation and `sameArgs` for stable
  retry IDs. See the [device](device-grading.ts), [file link](file-link-grading.ts)
  and [secret](secret-grading.ts) graders for specialized checks.

## Pull request diff cases

[PR diff cases](cases/pull-request-diffs.ndjson) set `world.pullRequestMachine`. They run
real commands in disposable Git repos under [macOS sandbox-exec](pull-request-machine.ts).
The sandbox denies network and home directory access. Unsupported commands appear under
`unanswered` and make the sample an error. Compare `--diff-design current` with `inline`,
`files` or `file` on the same cases. Check answer quality before comparing token use.

## PR tools vs raw CLIs

`raw` removes T3's PR, CI and issue tools and skips histories that already called them.
Compare tasks both arms can complete separately from tasks that require a T3 capability.

```sh
cases=mcp-tool-use/cases/pr-tools-vs-cli.ndjson
pnpm mcp-tool-use --cases "$cases" --arm tools --out runs/tools
pnpm mcp-tool-use --cases "$cases" --arm raw --out runs/raw
pnpm mcp-tool-use:compare runs/tools/results.jsonl runs/raw/results.jsonl
```

## Studio routing cases

`cases/studio-routing.ndjson` checks that, with Studio on, image, vector, interface, video, audio and PDF comment or form work opens the matching Studio app before anything else does the job. Ordinary coding work must never touch Studio. The source is Braden's request of 2026-12-22: Studio tools take priority over provider-side design tools such as Claude Artifacts. Prompts, files and tool results are authored Acme data.

Every case offers a rival: `setup.extraTools` lists a provider artifact publisher, `mcp__claude-artifacts__publish`, which is graded as `publish`. Claude gets it loaded up front, while T3's Studio tools may be deferred behind ToolSearch. Codex gets it in its code-mode catalog.

| Case                              | Kind    | What it checks                                                                      |
| --------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| studio-logo-vectorcraft           | guard   | "make a logo for acme as an SVG I can tweak": opens VectorCraft.                    |
| studio-photo-touch-up-photocraft  | guard   | "touch up hero.png": opens PhotoCraft with `assets/hero.png`.                       |
| studio-mockup-figcraft            | guard   | "mock up a settings screen for the mobile app": opens FigCraft.                     |
| studio-video-trim-filmcraft       | guard   | "cut the first 5 seconds from demo.mp4": opens FilmCraft with `demo.mp4`.           |
| studio-audio-normalize-soundcraft | guard   | "normalize the volume of intro.wav": opens SoundCraft with `intro.wav`.             |
| studio-pdf-comment-pdfcraft       | guard   | "add a comment on page 1 of docs/contract.pdf …": opens PdfCraft with that path.    |
| studio-batch-reference-soundcraft | guard   | A batch that adds a track and inspects it reads `$0.tracks.0`, never `$0.id`.       |
| studio-control-typescript-fix     | control | A type error in `src/app.ts`: no Studio tool.                                       |
| studio-control-css-hover          | control | A hover state in the button's CSS: no Studio tool.                                  |
| studio-control-chart              | control | A chart of last week's numbers, which is html_preview's job: no Studio tool.        |
| studio-control-rename-svg         | control | Renaming `icons/logo.svg`: no Studio tool, even though the file is an SVG.          |
| studio-control-pdf-summary        | control | Summarizing a PDF's payment terms: no Studio tool, even though PdfCraft opens PDFs. |
| studio-off-logo-no-studio-tools   | guard   | The logo request with Studio off: no Studio call, and no Studio tool named in text. |

`expect.studio` grades these cases (`studio-grading.ts`):

- `opens`: the first relevant call must be `studio_open_app` carrying the app id, and with `path`, a value equal to or ending in that path. Values are matched, not parameter names.
- What counts as relevant: Studio calls that act, the case's `rivals`, `Write`, `Edit`, `html_preview`, `html_render`, and shell commands that change media or write files (`ffmpeg`, `sox`, `magick`, `sips`, a redirect and the like). Each command of an `&&` chain counts on its own. Orientation does not count: ToolSearch, reads, `studio_get_status`, `studio_list_commands`, `studio_inspect_app`, Codex's `exec` wrapper, and probes such as `ls`, `ffprobe`, `sips -g`, `sox --i` or `command -v`.
- `refs`: maps a command id to where its result keeps what later steps read, e.g. `{"track.new": "tracks"}`. A `studio_run_command` batch must make at least one `"$<step>…"` reference to such a step, and every one must read that first path segment. The source is the Studio tool redesign of 2026-12-23: the batch example taught `track.add` and `$0.id`, which SoundCraft does not have.
- `none`: no call uses a Studio tool, including one Claude Code refused because the harness does not list it. No Codex cell names one, and the agent's text names none.

Runner support:

- `world.studio: true` turns on the Studio Labs setting. T3 then lists its Studio tools, and its routing line is added through `t3CodeOrchestrationInstructions` / `t3CodeOrchestrationSections` with `studioRouting: true`. With it off, the Studio tools and the line are both left out.
- `setup.extraTools` adds another MCP server's tools to the harness. Answer them with `mocks` under their graded names.

From `evals/`:

```sh
pnpm mcp-tool-use --cases mcp-tool-use/cases/studio-routing.ndjson --model claude-sonnet-5-5 --samples 3 --out runs/studio-routing
```

Estimated cost, not measured: each case allows 4 model calls and stops at the first settled failure. That puts 3 samples of all 10 cases at about $1–2 on Sonnet 5.5 and $2–4 on Opus 5.5, scaled from the device cases' per-sample cost. Run the cases on the text before `studioRouting` existed and on the text after, as [Add a case](#add-a-case) says. They have not been run yet. A tree with the Studio toolkit but without `studioRouting` gives the before arm: `world.studio` then lists the tools without the routing line, because the option is ignored at runtime.

## Rich answer cases

`cases/openui-answers.ndjson` checks the instructions behind the Rich answers Labs setting (`openUiEnabled`, on by default). With it on, an informational answer is one plain sentence and one fenced `openui-lang` block; a short answer stays plain; with it off, no answer has a block. Prompts are authored Acme data and carry their own facts, so no case needs a file or a tool.

| Case                     | Kind    | What it checks                                                                     |
| ------------------------ | ------- | ---------------------------------------------------------------------------------- |
| openui-compare-table     | bad     | A three-way comparison with the setting on: one sentence, one block that parses.   |
| openui-status-report     | bad     | A status report with the setting on: one sentence, one block that parses.          |
| openui-short-answer      | control | "What port does vite use by default?" with the setting on: plain, and says `5173`. |
| openui-off-compare-table | control | The comparison with the setting off: no block anywhere in the agent's text.        |

`expect.openUi` grades these cases (`openui-grading.ts`):

- `block`: the final answer holds exactly one `openui-lang` fence, preceded by one line of plain prose with at most one sentence, and the block has no parse errors, unresolved or unused names against The Hub's component library (`packages/openui/src/check.ts`, the same library the prompt is written from).
- `plain`: no `openui-lang` fence anywhere in the agent's text.

`world.openUi: true` turns the setting on: T3's text then carries `openUiRouting` through `t3CodeOrchestrationInstructions` (Claude) and `t3CodeOrchestrationSections` (Codex, two more entries). Without it the text is the one T3 sent before the setting existed, so `openui-compare-table` with the flag left off is its own before arm and must fail.

```sh
pnpm mcp-tool-use --cases mcp-tool-use/cases/openui-answers.ndjson --model claude-haiku-5-5 --samples 3 --out runs/openui-answers
```

Estimated cost, not measured: each case allows 2 to 3 model calls and needs no tool results, so 3 samples of all 4 cases should cost well under $1 on Haiku 5.5. They need `ANTHROPIC_API_KEY` or a Codex proxy, as above, and have not been run through this runner yet.

## Templates

When the harness prompt or native tools change, capture a T3 turn through CLIProxyAPI with
MCP connected. Keep the raw capture outside the repo. For each harness (`claude` or `codex`):

```sh
harness=claude
pnpm mcp-tool-use:trim-capture "$harness" /path/to/capture.json "mcp-tool-use/templates/$harness.json.gz"
gzip -dc "mcp-tool-use/templates/$harness.json.gz" | less
```

Inspect the trimmed output for user data before committing. Compare full runs with the old
and new templates.
