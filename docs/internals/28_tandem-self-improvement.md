# Tandem self-improvement

Phase 1 detects anomalies and can start a repair in a separate checkout. Its endpoint is a
reviewed draft. A model reporting success cannot authorize a merge, release, cluster change or
training run. The later phases below require separate gates outside the repair agent's control.

## 1. Detect locally

While [Tandem](26_tandem-turns-redesign.md) runs, the helper and server mark decisions, repeated
replies, dropped calls and unexpected helper exits in structured traces. The Mac helper reports
rebuilds and dropped buffer counts off the audio callback. The session compares launches within
three seconds by utterance or overlapping call timings in memory. Only the resulting boolean
reaches a span. Two legitimate tasks can share an utterance, and background speech can correctly
produce a run of ignores. These are leads that require reproduction.

An owner's scheduled thread or voice bubble calls `tandem_self_diagnose`. The
[analyzer](../../apps/server/src/desktopControl/TandemSelfHealth.ts) reads at most the latest
2 MiB of server traces and 64 KiB of bubble exits, looking back at most 15 minutes. Rotation,
disabled tracing or missing instrumentation can shorten coverage. An empty report means no
matching evidence. This does not enable [telemetry](27_tandem-telemetry.md), upload a
[problem report](25_problem-reports.md) or install a schedule.

The same call answers "what did you just do?" and "why did that take so long?". Beside the report,
[`TandemSelfObservation`](../../apps/server/src/desktopControl/TandemSelfObservation.ts) returns the
live state, the latest bubbles, a summary and the telemetry timeline. It finds bubbles by their
threads' recent turns, not by words.

- **The parts add up.** A bubble's `totalMs` is `speechToDecisionMs + launchMs + toolTotalMs +
  modelMs`. Tools side by side count once, and the time between turns counts for nothing. `modelMs`
  is what is left, so a cost nobody measures shows up there.
- **Lost on a restart.** How a bubble was decided and launched is kept in memory. One from before a
  restart has only its turns and tools, and its total starts at its first turn.
- **No words.** Tool arguments and answers, card text and speech stay out. A bubble's goal and status
  are the exception, cut to 80 characters. A failed tool gives a code, never its message.

## 2. Reproduce in isolation

Only `repair: true` asks for work. The live owner thread needs orchestration access and a mode
that permits work. Linked work, delegated children, bots and outside clients cannot invoke the tool. A bubble uses
the existing send approval. The [repair service](../../apps/server/src/desktopControl/TandemSelfRepair.ts)
checks the registered Hub project's fetch and push origin and launches Codex with the caller's
limits from `origin/main`. No caller-supplied prompt, project, model or path enters the job.

The brief requires a synthetic regression test that fails before the fix, passes afterward,
`vp run check:changed` and independent review of the final diff by a second model. Without all
four, stop. Phase 1 relies on the brief and a structured outcome. Phase 2 must verify the evidence
and reviewer identity against the candidate commit in the factory before merging. A fresh
worktree isolates edits, but is not a sandbox. Use a restricted worker with no live credentials
or installation access before granting unattended publication.

## 3. Roll out and recover (Phase 3)

Ship a verified Hub candidate through [signed auto-update](../operations/06_trucode-fork.md#releases).
Keep the independent startup-crash updater able to install a recovery build even when normal
startup fails. For cluster changes, snapshot the working `site-packages` and model pointer,
drain one replica, and swap only with admission closed and `calls=0`. Watch startup, readiness,
call errors and latency for 60 seconds before advancing. On a failed check or missing signal,
restore the snapshot and pointer, verify health before readmission, count a rollback and stop
the rollout. A failed restore leaves the replica drained and alerts the owner.

## 4. Learn on synthetic cases (Phase 4)

Each confirmed signature earns a synthetic case and a healthy control. Never seed them with user
words, audio, or reconstructions of either. Nightly on mini-2, use MLX LoRA with Qwen3.5-35B-A3B
on training cases separated from the frozen evaluation set. Compare v(N+1) and vN on the same
held-out cases and hardware. Require a strictly better aggregate score, zero per-case or safety
regressions and no latency regression. Missing results block promotion. Keep vN available for
the same guarded rollout and rollback. A promoted adapter never changes the gate or its tests.

## 5. Bound every iteration

- Only fixed anomaly names and counts enter a report or brief. No raw events, transcript,
  audio, hashes of words, identifiers, secrets or error text go to a PR or evaluation.
- One outstanding repair and at most one attempt per hour across **all** signatures on this
  host. Reserve before launch. Keep the time, failure count and local run reference across
  restarts. Follow restarts and wait for delegated review before charging an attempt.
  Reconcile on completion and before the next attempt. Missing structured success,
  failed launches, interrupted runs and rollbacks charge the budget.
- Two failures halt automatic work and alert the active pill. The tool also returns the halt
  to the routine. An ambiguous launch or unreadable state fails closed. Only an operator who
  has reconciled outstanding work may reset the local reservation with the server stopped.
- Startup recovery, rollback, privacy, the budget, authentication and permission checks are
  outside the loop's authority. Independent release policy must reject changes to them even
  if the reviewer, tests and model all agree.
