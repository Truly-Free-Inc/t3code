# Tandem turns redesign: orchestrator, bubbles and one control queue

Status: design, phase 1 of the work. Nothing here is built. It starts from the code on `main` as of
2026-12-29 and the problems Braden hit with real-time voice that day. Tandem's current shape is in
[19_desktop-control.md](19_desktop-control.md), [20_tandem-planner-actor.md](20_tandem-planner-actor.md),
[21_tandem-realtime-voice.md](21_tandem-realtime-voice.md) and
[22_tandem-task-ledger.md](22_tandem-task-ledger.md).

## What went wrong on 2026-12-29

| Seen                                                                      | Cause in today's code                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every draft wakes the agent, which answers "Listening." to half-sentences | `dispatchUtterance` sends every draft through `Turns.send` with `mode: "auto"`. When the planner thread has no active run, orchestration's `resolveDeliveryIntent` starts one (`start_immediately`), so a draft starts a full turn.                                                                                                                                                                                      |
| "Finished" lands mid-sentence                                             | The endpointer in `VoiceEndpointing.swift` ends an utterance after 600 to 1500 ms of quiet (3 s cap) and, when `finalize` times out, promotes the settled text to `final`. A thinking pause looks like an end.                                                                                                                                                                                                           |
| A steer waits while the agent thinks or runs a long action                | Steers are delivered by the provider. Per the Claude adapter's comments, Claude Code holds a steer behind a running foreground tool call (`pendingSteers`, then a delayed move of the call to the background); a `desktop_act` batch or `desktop_step` loop is such a call. Tandem adds its own waits: the helper reads one request at a time, and the TruSphere click finder answers one lookup at a time for everyone. |
| A pill message stopped a screenshot drag halfway                          | The helper decides interrupts before the server sees the words. `VoiceIntent.interrupts` trips on any revision that is not a continuation and on stop phrases found anywhere in the text, and those include "wait", "don't" and "do not". `StopSignal.request` then ends the running batch with `stopped: "steer"`. Which of these fired for the drag is not confirmed; both are plausible.                              |
| Speech meant for someone in the room becomes a request                    | Nothing filters relevance. Any actionable words (more than openers) become a draft or final.                                                                                                                                                                                                                                                                                                                             |
| A misheard name sent work the wrong way and was slow to stop              | A correction is just another utterance. Unless it trips `VoiceIntent`, it waits for the next tool boundary, and the agent keeps going on the wrong name meanwhile.                                                                                                                                                                                                                                                       |
| Reply bubbles stay until cleared by hand                                  | `Launcher.agentFinished` fades the pill only when its answer is empty. Callouts drawn with `id answer` stay until the agent clears them, and the rule asking it to ("update or clear your marks when the subject changes") is advice in `pillRules`.                                                                                                                                                                     |

Related noise, worth fixing first: **the task-ping flood.** `onPing` in `DesktopControl.ts:1436`
skips a pull request's first sighting only when it is open and not failing, so a first sighting of
a merged or closed PR pings. `pullRequests` and `pinged` live in memory, so after every server
restart each linked merged PR is "first seen" again. PR events come from
`thread.pull-request-synced`, `thread.metadata-updated` (which carries every PR on the thread) and
`thread.pull-request-link-updated`, so one metadata event after a restart pings for every merged
PR linked to a ledger task at once. An unchanged PR does not ping twice while the server runs
(`before === now` returns early; 500 entries are remembered). Each ping is a
`mode: "auto"` message that asks the agent to check and reply, which wakes the pill's thread.

## The model

Six pieces, from Braden's description:

1. **Orchestrator (surface).** Always listening, fast, never does the heavy thinking, so it answers
   at once.
2. **Bubbles (workers).** A bubble spawns as soon as an idea shows up in speech, drafts included.
   Before the utterance is finished a bubble only reads and prepares (Tandem's rule: no sends,
   deletes, purchases or role changes until finished). Bubbles with the same goal merge and share
   what they found. A bubble that later words contradict pops; the others keep going. A bubble with
   its answer lands as an action or a reply.
3. **Interrupt only on conflict.** A correction stops the wrong bubble right away and restarts it
   with the fix. Additions and clarifications reach the bubble at its next safe step. Nothing else
   interrupts.
4. **Control queue.** One screen, one mouse, one keyboard: one bubble drives at a time, in small
   slices so bubbles interleave. A waiting bubble pre-plans its next steps as described targets
   ("the Send button", grounded by the Holo click finder), then looks at the screen again before
   running them and re-plans only what changed. Work that needs no screen (connectors, APIs,
   search) runs in parallel and skips the queue.
5. **Relevance filter.** Background talk, TV, echo and speech to someone else are dropped without
   interrupting anything; relevant steering cuts in.
6. **Tidy screen.** Reply bubbles clear themselves when the subject changes.

### The honest limit

Nothing can be put into a model's chain of thought while it is being generated. A model reads new
input only when its provider starts a new request to it. There are two real options and the design
uses both:

- **Deliver at the next step, and keep steps short.** This is what steering already does. The
  control queue's slices and the bubbles' small batches exist to make "the next step" arrive soon.
- **Cut and restart** with the correction plus the work so far. Claude Code already does a version
  of this: a steer can end the current stream (`aborted_streaming`), and the adapter carries the
  cut-off text forward. Tandem's careful voice already restarts a run with `mode: "restart"`.

Any design that promises "the agent hears you mid-thought" is promising one of these two.

## Boundaries

- **Pill (Swift helper).** Listens, transcribes, endpoints, draws. It stops deciding what a
  revision means: `VoiceIntent.interrupts` shrinks to an explicit stop (a standalone "stop" or
  the Stop button). Everything else is the orchestrator's call.
- **Orchestrator.** One warm provider session that turns utterance revisions into verdicts: ignore,
  acknowledge, spawn, steer, merge, pop, correct, clear the screen. It never drives the screen and
  never runs a long tool.
- **Bubble.** A worker that does the task: today's planner agent, one per goal. It drives the screen
  only through the control queue.
- **Control queue (server, `DesktopControl`).** Owns the screen lease and slices. The only path to
  `MacHelper.act`.
- **What the server enforces.** Stops, the lease and, as today, the `t3_thread_send` forwarding
  gate. Outward GUI actions before "finished" stay agent policy, as in doc 21, which rejected a
  global blocker in the helper. A server gate for them would be a new safeguard (open question 9).

## Mapping onto today's code

| Piece                          | Lives today                                                                                                                                                                                        | Reused                                                                                                                                         | Changes                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pill drafts                    | `VoiceEndpointing.swift` (drafts, `continuation`, `interrupt`), `Launcher.swift` (sends `utterance` events), `onUtterance` / `dispatchUtterance` in `DesktopControl.ts`                            | Utterance ids, revisions, acks, at-least-once resend, one pending revision per utterance                                                       | Drafts go to the orchestrator, not the planner thread. A draft never starts a run.                                                                                           |
| Steers                         | `Turns.send` → `ThreadManagementService.sendToThread` (`mode: "auto"`) → `resolveDeliveryIntent` in `orchestration-v2/CommandPolicy.ts`; Claude's `pendingSteers`, Codex's `CodexSteerReceipts.ts` | All of it, as the "next safe step" delivery                                                                                                    | Additions are steers into the bubble's thread. Slices shorten the wait.                                                                                                      |
| Turns and restarts             | `Turns.launch`, `Turns.send` with `dispatch("restart")` (careful voice), `generationOf` and `Turns.unread`                                                                                         | `mode: "restart"` as the correction path                                                                                                       | `routed` is one global generation; it becomes per bubble.                                                                                                                    |
| Interrupts and stops           | `StopSignal.swift`, `VoiceIntent.interrupts`, `onStop` / `stopThread` (stops the pill's thread and `desktopThread`)                                                                                | The user's own stops (Escape twice, Stop, shortcuts, mouse takeover), unchanged                                                                | Speech no longer interrupts by phrase match. A correction interrupts one bubble, chosen by the orchestrator. A new out-of-band `cancel` lane in the helper (see below).      |
| `tandem_speak_reply` and ink   | `DesktopControl.speakReply` → `helper.answer` / `helper.speak`; `ANSWER_CALLOUT`; `InkEngine.answer`; `Launcher.agentFinished`                                                                     | Replies, callouts, reader card                                                                                                                 | Each reply is tagged with its bubble; a subject change clears that bubble's answer and callout.                                                                              |
| `desktop_act` / `desktop_step` | `DesktopControl.act`, `Steps.ts`, `Actor.ts`, `ClickFinder.ts`, `DesktopStepInput` in `packages/contracts/src/desktopControl.ts`                                                                   | `DesktopStepInput` (`action`, `target`, `text`, `expect`) is already a pre-plan of described targets; the 1.2 s frame reuse; `truhub_prefetch` | Every call takes the lease first. A slice is one `act` batch of at most a few lines or one `desktop_step` step.                                                              |
| Bubble records                 | `TandemTaskLedger.ts` (tasks that link threads, idempotent create, `expectedRevision`)                                                                                                             | A bubble that outlives a minute or lands as a long job becomes a ledger task                                                                   | Bubbles themselves are in memory (see Data model).                                                                                                                           |
| One driver assumptions         | `desktopThread`, `pillThread`, `requests`, `stopped`, `routed`, the per-turn borrowed pointer, shared ink                                                                                          |                                                                                                                                                | `requests`, `stopped` and `routed` become per bubble. The pointer is borrowed per lease, not per turn, so it does not fly home between slices. Ink marks carry their bubble. |

**One constraint the queue design rests on.** The helper's stdin loop (`DesktopControl.swift`)
handles one request and waits for it to finish before reading the next, and the server's
`request` holds a one-permit lock for the whole exchange. So every server-to-helper op, `ack`
included, waits behind a running `act` (on the server's lock, so the 5 s `ack` timeout does not
start until it is sent). Doc 21's "acks never wait behind a running batch" is stale. So today only the helper itself (pill events, the
user's keys and mouse) can stop a batch mid-flight; a server decision lands after the batch. Two
fixes, both needed: short slices, and a second reader for a `cancel` op that sets `StopSignal` from
the server. The cancel is the "stop the wrong bubble right away" path.

## The orchestrator

**Model and session.** Braden's direction (2026-12-29): most people already use The Hub with a
subscription (Claude, Codex, Gemini through Antigravity) and are always online, so cost and internet
access are not the constraint. The orchestrator is a fast hosted model on the user's own provider:
Haiku through Claude, Gemini Flash through Antigravity, or a GPT mini through Codex, whichever they
have. That is the default. No separate local model.

- **One warm, reused session.** Agent providers cost seconds to start a session (doc 20 rules them
  out as the actor for this reason). The orchestrator is a long-lived thread in the Tandem group,
  started with the pill's server and kept alive, so each verdict is a steer or a new turn on a
  running session, not a fresh CLI start. Its context is small and rolls over at quiet moments
  (a new provider session bumps `ContextEpoch`, which already resends the rules).
- **Verdicts are structured.** The orchestrator answers with one tool call, a new
  `tandem_orchestrate` MCP tool backed by a `DesktopControl` service method, never free text the
  server parses. Its input is the revision, the open bubbles' goals and states, and what was last
  shown or said.
- **Usage caps.** Subscriptions have limits, so the orchestrator weighs in only on meaningful
  changes, not every draft word: the first actionable clause of an utterance, a revision whose
  settled prefix changed (a possible contradiction), a revision that adds a clause, and the final.
  Repeated revisions inside 300 ms coalesce, as one pending revision does today.
- **Fallback.** When the provider is slow (no verdict within a deadline) or reports it is near its
  limit, Tandem falls back to today's path for that utterance: the finished text goes to the planner
  thread as in doc 21. The fallback is per utterance, logged, and visible in the timing log.
- **Local filter, later and only if needed.** If a warm hosted session cannot meet the latency
  target, add a small local relevance filter in front of it, as Nova Control does. Not built first.

**First acknowledgement.** A model reply in under 500 ms is unlikely for a hosted model even with a
warm session (unmeasured; measuring warm-session latency per provider is the first task of phase 1,
and decides whether the local filter is needed). The sub-500 ms acknowledgement is therefore the pill's own: its status changes
the moment actionable words are heard (server-side, no model). The orchestrator's spoken or written
acknowledgement, if any, follows its verdict. Whether it speaks at all is an open question, because
doc 21 chose a silent pill.

**Relevance, borrowed from Nova Control.** Nova's gate (`bridge/src/novacontrol/relevance.py`) is a
cheap rule pass, then a model: drop hesitations and one-word acknowledgements unless it just asked a
question, drop echoes of its own speech (word overlap with what it last said), then ask the model
with one of two prompts, "mid-turn" (is this steering the current task, or someone else, TV or
thinking aloud?) and "after reply" (is the owner talking to the assistant or to someone in the
room?). Unreachable model: fall back to cue words. Tandem takes the rule pass as code in front of
the orchestrator (echo uses the text of the last `tandem_speak_reply`), and the two prompts as the
orchestrator's `ignore` verdict. Nova's ~110 ms is for `qwen2.5:1.5b` on CPU on its own machine,
on finished utterances behind a wake word. It is not a target for a hosted model on drafts.

Hard cases to keep in the test set: a question to a family member in the room; dictating a message
to someone else while the pill listens; "tell her I'll be late" (for Tandem, about someone else);
TV dialogue that sounds like a command.

## Bubbles

**What a bubble is.** A worker thread in the Tandem group, running the planner model, with the
pill's rules. Recommended because it reuses everything a planner does today (every provider, all
Tandem tools, steering, restarts, the ledger's links and pings) and the user can open it to see what
it did. To beat startup cost, the server keeps one warm worker session ready and starts the next
when it is taken.

The strongest case against: threads are heavy. Each carries event-sourced history, a provider
session and subscription usage; spawning one per draft idea could start several sessions for one
sentence; merging means copying text between threads; and the sidebar fills with short-lived rows.
The alternatives are worse on the axes that matter: an in-run subagent is provider-specific and
cannot be steered or popped on its own, and a server worker on `TextGenerators` (like `Actor.ts`)
needs a model API key, which Braden wants to avoid. Mitigations: bubbles live in a snoozed group,
spawn only on the orchestrator's verdict (not per draft), and a cap on live bubbles is an open
question.

**Before finished.** A bubble spawned on a draft is unarmed: it may read, look, search, open and
navigate, and type into a field without submitting. As today, the rules tell it so and the server
gates only `t3_thread_send` forwarding; an unarmed bubble is a label the rules and the queue's order
read, not a new block. The final arms
every bubble whose goal it still supports.

**Merge.** Two bubbles have the same goal when the orchestrator says so. The older one (or the one
further along) survives; the other's findings go to it as one steer, and the other pops. Findings
are short notes the bubble wrote (what it opened, what it found, a draft it prepared), not its
transcript.

**Pop.** Later words contradict a bubble's goal: it stops at once if it holds the lease (out-of-band
`cancel`), else its run is interrupted. Because it was unarmed, it did only reversible things; the
screen is left as it is. A popped bubble's thread stays, archived with the group.

**Land.** A bubble with its answer either acts (armed, through the queue) or replies with
`tandem_speak_reply`, tagged with its id.

**Correct.** A correction ("not that person, the other one") is a conflict. The orchestrator names
the bubble, the server cancels its slice and restarts its run with `mode: "restart"`, carrying the
correction and the bubble's findings. This is the cut-and-restart option from the honest limit.

## Control queue

- **Lease.** `DesktopControl.act`, `desktop_step` and the core tools that change the screen take a
  lease for their bubble first. One holder at a time; reads that need no frame (`tandem_list_tabs`,
  `tandem_list_windows`, connectors, search) need no lease.
- **Slice.** At most a few `act` lines or one `desktop_step` step, and about 2 s, then the lease
  passes on if anyone waits. Slices end at a step boundary, never inside a drag or a typed string.
- **Pre-plan.** A waiting bubble writes its next steps as `DesktopStepInput`s, which already name
  targets in words. When its slice comes, the server takes a fresh frame (or reuses one under 1.2 s
  old with nothing done since), and the bubble re-plans only the steps whose targets moved or
  vanished. With a direct Holo URL, `truhub_prefetch` warms the click finder on waiting plans.
  Through TruSphere there is no prefetch, one lookup at a time for everyone, and `move` to a
  description fails, so pre-planning saves less there.
- **Order.** Corrections first, then armed bubbles, then unarmed ones, first come first served
  within each. Starvation and fairness rules are open questions.
- **The pointer.** Borrowed per lease and restored when no bubble is waiting, so the cursor does not
  fly home between interleaved slices.

## Tidy screen

Each reply and callout carries its bubble id. When the orchestrator's verdict says the subject
changed, the server clears the answer card and the bubble's callouts (an empty `answer`, and
`clear` for its ink ids). A landed bubble's reply stays until then. Whether replies also fade on a
timer is an open question, since Braden asked for clearing on subject change.

## Data model

All in memory per pill session, like doc 21's utterance state. A bubble that becomes a long job
moves into the ledger, which is persisted.

```ts
type Bubble = {
  id: string; // "b-<uuid>"
  goal: string; // one line, orchestrator-written
  threadId: ThreadId; // the worker thread
  utterances: Array<{ id: string; rev: number }>; // the speech it came from
  state: "preparing" | "waiting" | "driving" | "landed" | "popped";
  armed: boolean; // true once a final still supports its goal
  findings: Array<string>; // short notes, shared on merge
  plan: Array<DesktopStepInput>; // next steps, described targets
  planFrameAt?: number; // capturedAt of the frame the plan was made on
  mergedInto?: string;
  taskId?: string; // ledger task, once it is a long job
  createdAt: number;
  lastActiveAt: number;
};

type QueueEntry = {
  bubbleId: string;
  kind: "correction" | "armed" | "unarmed";
  enqueuedAt: number;
};

type Verdict =
  | { kind: "ignore"; reason: "filler" | "echo" | "side-talk" | "tv" }
  | { kind: "spawn"; goal: string }
  | { kind: "steer"; bubbleId: string; text: string }
  | { kind: "merge"; into: string; from: string }
  | { kind: "pop"; bubbleId: string }
  | { kind: "correct"; bubbleId: string; text: string }
  | { kind: "clear-screen" };
```

The verdict and bubble contracts go in `packages/contracts` so clients can show bubbles. Nothing
new is persisted beyond ledger tasks.

## External dependencies

- **Orchestrator model:** the user's provider subscription (Haiku, Gemini Flash, GPT mini), through
  the existing provider adapters and a warm session.
- **Holo click finder:** direct URL or through TruSphere, as today. TruSphere's single queue caps
  how much interleaving helps clicks.
- **Kokoro TTS (in progress):** local speech through `apps/server/src/speech` (`LocalSpeechSynthesis`
  on audio-cpp) is on `main`; the work-in-progress branch `t3/tandem-kokoro-text-to-speech-voice`
  has no commits beyond `main` yet, so nothing Tandem-specific was read. If the orchestrator speaks acknowledgements, Kokoro is how, sentence by sentence as
  Nova does. Its text also feeds the echo filter.
- **Apple `SpeechTranscriber`** and the Gemini Live option, unchanged.

## How we will know it works

Scripted live set on the Mac, recorded, baseline first (today's real-time voice), then each phase.
All times from the helper's monotonic clock and the existing `tandem.voice` timing log, extended
with bubble and verdict events (ids and timings only, never text).

| Measure                                                   | Target                                    |
| --------------------------------------------------------- | ----------------------------------------- |
| First acknowledgement (pill state) after actionable words | under 500 ms                              |
| Orchestrator verdict after a meaningful revision          | p50 ≤ 0.8 s, p90 ≤ 1.5 s (warm session)   |
| Correction to wrong bubble stopped                        | p90 ≤ 0.5 s if driving, ≤ 1.5 s otherwise |
| Addition delivered to its bubble                          | p90 ≤ one slice                           |
| Clicks and navigation, sends, on-screen answers           | doc 21's targets hold                     |
| Agent runs started by drafts                              | 0                                         |
| Filler replies ("Listening.", "…")                        | 0                                         |
| Interrupts that were not conflicts                        | 0                                         |
| Side talk acted on (outward)                              | 0; any action ≤ 1 in 20                   |
| Relevant steering dropped                                 | ≤ 1 in 20                                 |
| Wrong early actions                                       | ≤ 1 in 20 (doc 21's bar)                  |
| Replies still on screen after a subject change            | 0                                         |
| Pings per real PR change                                  | at most 1                                 |
| Utterances that fell back to today's path, and why        | reported, not targeted                    |

Unit tests where the logic is pure: verdict handling, merge and pop, lease order, the ping dedupe. Evals for the orchestrator's prompt and `tandem_orchestrate` description, per
`evals/README.md`, with the hard cases above.

## What this reverses

Doc 21 says "Not built: a side model that decides on its own" and keeps the pill silent. The
orchestrator is that side model, and it may speak. Doc 21's interrupt rules (the helper decides by
continuation and stop words) are replaced. Those pages are rewritten when the matching phase ships,
not in this design PR.

## Phased plan

Smallest useful step first. Braden asked for this plan in the doc. Each phase ships behind a
setting and a person decides when it turns on.

0. **Stop the ping flood.** In `onPing`: a first sighting of a merged or closed PR is not news;
   seed `pullRequests` from current snapshots at startup (or persist it) so a restart does not
   re-sight everything. Keep `updatedAt` in the key, so checks failing a second time still ping.
   Failing test first.
1. **Drafts don't wake the agent; a fast layer acknowledges.** A draft never starts a run: when the
   planner has no active run, `dispatchUtterance` holds it and the final goes as today. The pill
   shows "heard" at once. Then add the warm orchestrator session with the relevance rule pass and
   `ignore` verdicts, and the subject-change clear for replies. Fallback to today's path from day
   one. Cost: holding drafts gives up doc 21's early start on an idle planner until bubbles ship;
   a running planner still gets drafts as steers.
2. **Interrupt only on conflict.** Speech stops tripping `StopSignal` by phrase match or
   non-continuation; only an explicit stop does. The orchestrator's `correct` verdict restarts the
   planner's run with the fix. Add the helper's out-of-band `cancel` reader.
3. **Bubbles.** Worker threads with a warm spare, unarmed until final, merge and pop, findings,
   landing. Ledger tasks for long jobs.
4. **Control queue.** Lease, slices, per-lease pointer, pre-planned described steps with re-look
   before running, parallel non-screen work.

## Open questions for Braden

1. **Who decides "conflict":** the orchestrator (recommended: it sees all bubbles), a separate fast
   classifier, or the bubble itself when the steer arrives?
2. **When to spawn on drafts** versus wait for clarity: first actionable clause (recommended), a
   minimum word count, or only when the orchestrator is confident?
3. **What is shared on merge:** short findings notes (recommended), the survivor reading the
   other's thread, or prepared screen state only?
4. **Queue fairness:** corrections first, then armed, then unarmed is the proposal. Slice length?
   Should a bubble that has waited long jump ahead?
5. **Cost limits on speculative bubbles:** a cap on live bubbles, on orchestrator calls per minute,
   or none since subscriptions are flat?
6. **Default orchestrator provider:** Haiku where available is the suggestion. Order of preference
   when someone has several subscriptions, and does the user pick in Settings → Tandem?
7. **Does the orchestrator speak?** Doc 21 keeps the pill silent; Braden's model has the orchestrator
   answering at once. Words in the pill, Kokoro voice, or only a status change?
8. **Timed fade for replies** in addition to clearing on subject change?
9. **New safeguards, only if you want them:** a server block on outward GUI actions from an unarmed
   bubble, or a bubble confirming a contact name when the transcript is uncertain. Neither is in the
   design unless you ask.
10. **Fallback deadline:** how long to wait for a verdict before falling back to today's path (the
    proposal is 1.5 s), and what "near its limit" means per provider.
