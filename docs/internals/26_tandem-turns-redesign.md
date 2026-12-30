# Tandem as a live session: orchestrator, bubbles and one control queue

Status: design, phase 1 of the work. Nothing here is built. It starts from the code on `main` as of
2026-12-29 and the problems Braden hit with real-time voice that day. Tandem's current shape is in
[19_desktop-control.md](19_desktop-control.md), [20_tandem-planner-actor.md](20_tandem-planner-actor.md),
[21_tandem-realtime-voice.md](21_tandem-realtime-voice.md) and
[22_tandem-task-ledger.md](22_tandem-task-ledger.md).

Braden's decisions (2026-12-29):

- **Tandem leaves the thread (decided).** In Braden's words: "Tandem becomes an always-on live
  session whenever it's active, hosted by the Hub's server." The session holds the bubble board and the control queue. Bubbles do their heavy work in normal
  threads on the user's own subscription models, and those threads are the record. The pill and the
  screen show live status, answers and the board, with no chat to scroll.
- **The main path is a phone call to our AI cluster.** Self-hosted streaming speech-to-text and a
  small self-hosted orchestrator model run on the cluster (the tf-ai mini boxes). Words stream into
  the model's memory one by one (incremental prefill with prefix caching), and it decides
  continuously while the user is still speaking: corrections cut in at once and newer words replace
  older actions. Nothing waits for the user to stop talking. When a bubble may start is open
  (question 18). Everyone reaches it through TruSphere
  over one live connection, as the click finder is reached today.
- **The fallback.** When the cluster is busy or down, the session asks a warm fast model on the
  user's subscription about once a second while words are changing (and at once on a correction
  word).
- **Rollout:** Braden and a few others first, then wider.

## North star, product requirement and design principle (decided)

**North star (Braden):** build it, and build the architecture so well that it feels like talking
to a human.

Braden, 2026-12-29: **"Tandem needs to work like a really good product that our users use
internally. It needs to be helpful. It should not prevent users from doing anything
unnecessarily."**

How the design reads it (an interpretation, not Braden's words):

- When in doubt, help. Holding, confirming and refusing are costs, not safe defaults.
- A gate must protect something real. For send, delete and buy, a clear instruction is the
  approval; an approval bubble appears only when Tandem is not sure.
- A popped read-only bubble is cheaper than a blocked user.

**Design principle: next to the thing it's about (Braden).** Every bubble, status, answer and
callout appears on screen next to the thing it is about, not in a fixed place. Approval bubbles are
one case: approving a Slack message shows next to that message or window, not in a corner or only in
the pill.

### What today's code gives placement

- **Cards beside a box.** `calloutFrame` in `InkEngine.swift` already places a card beside an anchor
  rectangle (right, then left, then below, then above), keeps its side as words grow, and avoids
  covering the anchor. Any bubble can use it once it has a box.
- **Window bounds and ids.** `tandem_list_windows` (`AccessibilityEngine.swift`) returns each
  window's id, app, title, display and bounds; `tandem_read_screen` returns elements with their
  frames. Both are macOS only.
- **Holo locate** answers with a point, not a box (`ClickFinder.ts`), so a Holo-found target gives
  a spot to sit beside, padded to a small box, while an element from `tandem_read_screen` gives a
  real frame.
- **Ink does not follow windows.** A mark stores only its display and screen points (`Mark` in
  `InkEngine.swift`); nothing tracks the window under it, so a card stays where it was drawn when the
  window moves, scrolls or closes. Following a window would be new: re-reading its bounds (for
  example an Accessibility move observer) and moving the card.
- **Windows.** The Windows helper draws no ink, no pill, no reader card and has no window or element
  tools (doc 19's helper table), so nothing can be placed next to anything there yet.

### Everything that assumes a fixed place today

| Thing                                         | Fixed place today                                                                            | Under the principle                                                                                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The pill's reply bubble (`helper.answer`)     | Into the agent's open `answer` callout if there is one, else a white bubble below the pill   | Beside what the answer is about; the bubble under the pill only for answers with no on-screen subject (open question 23). |
| The reader card (`tandem_show_answer`)        | Floating, draggable, on the display the user is active on (`ReaderPanel`, `activeDisplay()`) | Beside its subject when it has one; otherwise open question 23.                                                           |
| Status ("Working", "Thinking", the title)     | On the pill (`Launcher`), top rail or where the user pinned it                               | Each bubble's status beside the window it works in; Tandem's own status is open question 23.                              |
| The bubble board                              | Planned as a client view and on the pill                                                     | Each bubble shown beside its target; the overview of all bubbles has no single target (open question 23).                 |
| Approval bubbles                              | New                                                                                          | Beside the field, button, message or window of the action (proposal below).                                               |
| Notices about Tandem itself (`helper.notice`) | On the pill                                                                                  | No on-screen subject; open question 23.                                                                                   |
| Callouts and labels the agent draws           | Already beside a box the agent gives, at fixed screen points                                 | Unchanged, plus following the window if that is built.                                                                    |

**Approval placement (proposal, not decided):** beside the exact field or button if it is visible
(located by Holo or the element tree), else beside the app window, on the same display. If the
action will open something, start by the window in use and move once the target opens. Where to put
an approval with no on-screen target (a background send or an API call) is folded into open
question 23.

**Open, without a picked answer** (questions 23 to 25):

- Where things with no on-screen target go: background work, the overview of all bubbles, Tandem's
  own status, general answers.
- What the pill is still for once answers and status move next to their subjects.
- What happens when the target moves, is covered or closes; when a bubble lands beside the wrong
  thing; when the target is on a display the user is not looking at; and when bubbles show during
  screen sharing.

### Every gate, and what it protects

| Gate                                                     | What it protects                                                     | Rule after this check                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting a bubble                                        | Nothing beyond usage: a new bubble's reads and prep can be popped    | No steadiness wait. Start as soon as an action and a target are both present; update or pop if the words change (open question 18).                                                                                                                                                                             |
| Clarifying questions                                     | A wrong step that cannot be undone                                   | Act on the best guess and say what it was. Ask only when there is no reasonable guess, or a wrong guess cannot be undone.                                                                                                                                                                                       |
| Ignoring background talk                                 | Real: speech to someone else becoming an action (the 2026-12-29 bug) | Kept, but only for speech that is clearly not for Tandem. Ignored words stay visible, dimmed, in the live transcript, and "do that" or "that was for you" acts on the last ignored phrase, so a wrong ignore costs one sentence, not a repeat of the request.                                                   |
| Approval for send, delete, buy, role changes             | Real: an irreversible step the user did not want                     | A clear, completed instruction is the approval. An approval bubble, answered by voice, only when Tandem is not sure or the instruction is incomplete; it appears in advance. No end-of-speech wait.                                                                                                             |
| The tool-layer approval check                            | The same, enforced so a model cannot skip it                         | Irreversible tools run only with an approval on record; a clear instruction counts. Screen clicks cannot be classed exactly (open question 9).                                                                                                                                                                  |
| When Tandem speaks                                       | Not talking over the user, not hearing itself                        | Open (question 10). The reply's text shows on screen at once.                                                                                                                                                                                                                                                   |
| The control queue                                        | Real: two bubbles fighting over one screen                           | It holds bubbles, never the user. The user's own mouse and keyboard always win at once (as today: moving the mouse hands the cursor back and ends the batch with `stopped: "user-input"`); the queue resumes when the user is idle. Typing in the pill never queues. Work that needs no screen skips the queue. |
| The board re-check before running pre-planned steps      | Real: clicking where a target used to be                             | Kept. It costs no user wait: it reuses a frame under 1.2 s old when nothing changed, and only steps whose targets moved are re-planned.                                                                                                                                                                         |
| Cluster full, down, or user not on the rollout list      | Latency for the callers already on the box                           | Never refuses the user: the session drops to the subscription fallback without a prompt, the pill shows which path is live, and the last resort is today's thread path.                                                                                                                                         |
| `steer` only from correction words (open question 17)    | Unwanted interrupts from the add-versus-steer misread                | Leans no: limiting `steer` would block real corrections. Allow it from any decision and measure the misread.                                                                                                                                                                                                    |
| Bubble feature rules ("promote first", refused sends)    | Keeping short-lived bubbles out of lasting features                  | Never a refusal. Sharing, linking a PR, delegating, forking, handoff or a scheduled task on a bubble promotes it automatically and then proceeds. An agent's send to a bubble is delivered through the session as an `add`.                                                                                     |
| A user stop refusing the rest of the turn (today's rule) | Real: "stop" meaning stop for a model that keeps calling tools       | Kept, unchanged; the user's next message clears it.                                                                                                                                                                                                                                                             |
| The `t3_thread_send` forwarding gate                     | Real: forwarding as the user without their say-so                    | Becomes the approval check for forwards: a clear instruction or a spoken yes.                                                                                                                                                                                                                                   |
| Decision engine limits (20 a minute per caller label)    | TruSphere's capacity, not ours                                       | Not a Tandem gate: Tandem gets its own label, and a limit hit fails open to the subscription model.                                                                                                                                                                                                             |

## Nothing waits for you to stop talking (decided)

Braden, 2026-12-29: **"The orchestrator doesn't even have to know that he has stopped talking."**
Tandem does not depend on detecting the end of speech anywhere: not for decisions, not for
irreversible steps, not on the fallback. The old question of how long a pause should be is closed as
not needed, and how often the orchestrator decides is a tuning detail for the spike, not a product
question.

- **Settled words.** A word counts as settled when re-decoding stops changing it (unchanged across
  two of Parakeet's 300 ms re-reads). No pause is involved.
- **Decisions** run continuously on the live transcript, on the call and on the fallback.
- **Irreversible steps** need an approval, and a clear, completed instruction is itself the
  approval (next section). Nothing waits for silence.
- **Speaking back** is open (question 10). Whatever the rule, it cannot be "wait for the end of
  speech". Cases it has to cover:
  - **Tandem hearing itself.** Echo cancellation is needed before Tandem speaks at all, or its own
    voice becomes transcript; the text echo filter (Nova's word overlap) is a second line, not a
    replacement.
  - **Someone else's voice** starting while Tandem speaks.
  - **Talking over the user.**

## Irreversible steps and approval (decided)

Decided by Braden:

- Reads, prep and reversible actions run with no prompt.
- **A clear, completed instruction ("send that to Brian") is itself the approval.** Tandem runs it
  with no bubble and no confirmation.
- **An approval bubble is only for when Tandem is not sure** the user wants the action, or the
  instruction is incomplete. It appears in advance, as soon as the conversation seems to be heading
  toward that action, so approving is instant. If the words change, it updates or pops like any
  other bubble. It shows the action, exactly what (the text, a file preview, the item and price) and
  to whom or what, so one word approves it.
- **Approval is by voice** ("yes" or similar). Nothing may require a click.

**Enforced in the tool layer, not by the model.** A bubble has no way to run an irreversible tool
without an approval on record. The session issues approvals, never the bubble's own model, in
exactly two ways: the orchestrator marks an instruction clear and completed, or the user says yes to
an approval bubble. The tool-call check accepts either one. A bubble's model asking to skip it has
no path.

**How each tool is classed.** Every tool carries an effect class: read, reversible or irreversible.

- The Hub's own tools declare it in their definitions (`packages/contracts`).
- Third-party MCP tools are classed from their MCP annotations (`readOnlyHint`, `destructiveHint`,
  `openWorldHint`), which the Claude adapter already maps today. A tool with no annotations is
  classed irreversible, which costs little because a clear instruction is its approval.
- Moving to the trash counts as reversible.
- Screen actions are the hard case: a click on a Send button cannot be classed exactly from the
  click (doc 21 found that a blocker on keys and labels breaks navigation and still misses
  buttons). Open question 9.

**Merge and pop.** An approval belongs to the action it approves. When bubbles merge, a pending
action and its approval move to the surviving bubble with the action. When a bubble pops, its
pending actions, approvals and approval bubble go with it.

**Open, with what is at stake** (questions 19 to 22, no fix built in):

1. How does Tandem judge "clear and completed" from words alone, when it does not detect the end of
   speech? "Delete the old invoices... except March" sounds complete before the qualifier.
2. What happens when speech-to-text mishears, or later rewrites, a clear-sounding instruction that
   has already run? "Brian" heard as "Bryant".
3. If the bubble changes as the user says yes, which version was approved?
4. Does any "yes" count while a bubble is up?

A spike on 2026-12-29 measured hardware, latency and capacity for the cluster path on tf-ai-mini-1
(M5 Pro, 64 GB). Its numbers are below, p50 / p95 in ms, counted from the moment a pause is sent.
Its bottom line was that once a pause is detected, speech-to-text, model and TruSphere together
take about 300 to 400 ms, so waiting for the pause dominated. That led to the decision to decide
continuously instead; the spike measured decisions at pauses only, so capacity at a higher decision
rate is unmeasured. Full tables are in the "Spike results" section of Braden's live notes page.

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

The first six share a root: **the pill's only way to tell the agent anything is a message in a
thread**, and a message in a thread is a turn or a steer. Drafts, corrections, side talk and pings
all arrive as turns or steers to one busy agent.

Related noise, worth fixing first: **the task-ping flood.** `onPing` in `DesktopControl.ts:1436`
skips a pull request's first sighting only when it is open and not failing, so a first sighting of
a merged or closed PR pings. `pullRequests` and `pinged` live in memory, so after every server
restart each linked merged PR is "first seen" again. PR events come from
`thread.pull-request-synced`, `thread.metadata-updated` (which carries every PR on the thread) and
`thread.pull-request-link-updated`, so one metadata event after a restart pings for every merged
PR linked to a ledger task at once. An unchanged PR does not ping twice while the server runs
(`before === now` returns early; 500 entries are remembered). Each ping is a `mode: "auto"`
message that asks the agent to check and reply, which wakes the pill's thread.

## The model

Six pieces, from Braden's description, now hosted by the live session:

1. **Orchestrator (surface).** Always listening, fast, never does the heavy thinking, so it answers
   at once. A small model on our cluster, fed word by word; a warm subscription model on the fallback.
2. **Bubbles (workers).** A bubble starts once there is enough in the speech to start it from
   (the rule is open question 18), drafts included.
   Reads, prep and reversible actions run freely; sends, deletes, purchases and role changes need
   an approval, which a clear instruction gives. Bubbles with the same goal merge and share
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

The live session does not break this limit. It changes who waits: the user talks to a session that
is never busy, and only bubbles wait for their next step.

## Why a live session and not a thread

**Drafts stop being turns by construction.** Speech goes into the call, not into a thread. Nothing
becomes a turn until the orchestrator emits `start`, `add` or `steer`. "Listening." replies to
half-sentences have no path to happen: there is no agent turn to reply.

**Steers stop queueing behind work.** The user never steers a busy agent. Everything they say goes
to the orchestrator, which is listening, not working. It routes: an addition becomes `add` into one
bubble at its next slice, a correction becomes cancel and restart (`steer`), side talk is
`ignore`d. The wait for a busy model still exists, but it is the bubble's, and the user hears the
orchestrator meanwhile.

**Corrections cut in mid-sentence.** On the cluster path the orchestrator has every word in memory
as it is said and decides continuously, so "no, not that one" can produce `steer` before the
sentence ends. This does not
break the honest limit: the orchestrator is not generating while it listens, it is reading
(prefill). It generates only a short list of actions, and if a word arrives while it does, that
generation is cut and redone on the longer prefix, which is cheap because the prefix is cached.

**Interrupts become a decision, not a pattern match.** The helper no longer decides from words. The
orchestrator, which sees every bubble, decides whether anything stops.

**What it does not fix by itself.** Acting while the user talks means acting on words that may
change. Newer words replace older actions; for irreversible steps, judging "clear and completed"
without an end of speech is open (question 19).

**The strongest case against.** Two parts.

- **The surface rewrite.** Today the pill's thread gives Tandem durability (event sourcing),
  history, remote and mobile visibility, and every provider's plumbing for free. The session's state
  is in memory, so a server restart loses the live board (bubbles' threads and ledger tasks
  survive). Every client needs a board view: new UI on web, desktop, `apps/mobile` and
  `apps/mobile-nitro`.
- **The cluster dependency.** Tandem's main path depends on our cluster and on TruSphere being up
  and having room, and every user's microphone audio goes to our boxes. How many calls a box holds
  at once is unknown until the spike reports.

The answer to both is the same: migrate behind a setting, roll out to a few people, and keep a
fallback that needs neither the cluster nor a thread.

## Boundaries

- **Pill (Swift helper).** Captures the microphone, holds the call's live connection to TruSphere
  (as it holds the Gemini Live connection since #186, so audio never crosses the server's single
  request lane), shows the live transcript and status, and draws. Transcript and actions from the
  call reach the server as helper events. It stops deciding what words mean:
  `VoiceIntent.interrupts` shrinks to an explicit stop (a standalone "stop" or the Stop button).
  Whether the helper or the server owns the connection is open question 2.
- **The call (cluster).** Streaming speech-to-text and the orchestrator model on the same box, per
  user. Emits the live transcript and actions. Never touches the screen or a thread.
- **TruSphere.** Grants each call (the rollout list lives here), relays the one live connection, and
  says no when the cluster is full, which sends the session to the fallback.
- **Live session (`TandemSession`, a new server service next to `DesktopControl`).** One per server,
  alive while desktop control is on. Holds the transcript it is shown, the board, the control queue
  and what is on screen. Applies actions and runs the fallback. Publishes the board to clients. Its
  operations are service methods, so MCP tools and scheduled tasks reach them too.
- **Bubble.** A normal thread running the planner model on the user's subscription, with the Tandem
  rules, one per goal. It drives the screen only through the control queue.
- **Control queue (in the session, in front of `DesktopControl.act`).** Owns the screen lease and
  slices.
- **What the server enforces.** Stops, the lease, and the approval check on irreversible tools
  (a clear instruction or a spoken yes). Screen clicks cannot be classed exactly (open
  question 9).

## The call: orchestrator on our cluster (decided)

**Hearing.** Self-hosted streaming speech-to-text on the cluster, no cloud speech vendor. Parakeet
is the reference: Nova Control runs `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` (about 0.1 to
0.3 s per finished request on its machine), and The Hub already ships Parakeet for composer
dictation in `SpeechService` (`apps/server/src/speech`, default `parakeet-unified-en-0.6b`, Q8 GGUF,
731 MB, with streaming partial text). Tandem does not detect the end of speech; a word is settled
when re-decoding stops changing it.

Measured: Parakeet TDT v2 (Nova's model) on the mini's CPU, re-reading the audio every 300 ms, shows
a word about 100 ms after it is spoken (p50; p95 ~1,050 ms, from early words being rewritten in a
long sentence); after a pause the whole transcript is final in 150 / 210 ms, which the design no
longer relies on. The true streaming
Parakeet builds were slower (465 / 630 ms with 560 ms chunks; the 240 ms build falls behind real
time). One mini's CPU keeps up with 8 people talking at the same moment and falls behind at 12.

**Words into the model's memory.** The orchestrator's context is one append-only stream, so its
cache only grows at the end:

1. the rules (fixed, cached for every call),
2. at call start, the board and a one-line screen summary,
3. then, as they happen: each word once it is stable (see below), board changes, bubble reports
   and screen-summary changes.

At quiet moments the call rebuilds its context from the rules, the current board and the last
~30 s of transcript, so it stays small.

**Continuous decisions (decided).** The orchestrator reads and acts on the live transcript while
the user is still speaking; nothing waits for them to stop. A correction word ("no", "not",
"wait") triggers a decision at once. When a new bubble may start is open (below). If newer words
change the answer, the earlier action is replaced or the bubble popped. Irreversible steps follow
the approval rules above.

Each decision is a short structured list of actions: `start` (a bubble), `add` (to a bubble at its
next safe step), `steer` (a conflict: cancel the bubble's slice and restart it with the fix),
`merge`, `pop`, `approve` (show an approval bubble), `reply` (a brief answer, shown at once), `ignore`, or **`keep`** (no
change). The output grammar makes `keep` a single token, because most decisions while someone talks
change nothing, and decode time is the cost that grows with the decision rate.

**When a bubble may start (open, pending Braden).** _Superseded: "a prepare-only bubble starts
mid-sentence as soon as a clear idea appears."_ Braden reopened it: something has to gather the
thoughts and make sure there is enough to start a bubble from, and a bubble cannot start until
there is. Continuous decisions, `add`, `steer`, `pop` and approval are unchanged; only the
`start` rule is open (question 18). The options:

- **(a) The orchestrator decides.** On each transcript update it answers `hold`, `start`, `update`
  or `pop`, and says `start` only when an action (find, open, draft, check) and a target (a person
  or thing) are both present and unchanged across 2 to 3 updates. New bubbles are "forming": reads
  and prep only. _Against:_ the steadiness check lives inside the model, so it is hard to test and
  tune, and the model has to remember its own last answers; at the per-clause rate, 2 to 3 updates
  can be several seconds.
- **(b) A plain rule.** A verb plus a noun, steady for about 0.5 s, with no model. _Against:_ it is
  exactly the rule that lets side talk through ("hand me the remote" is a verb and a noun), so it
  brings back the 2026-12-29 bug of speech to someone else becoming a request, and it cannot read
  "pull up what she sent" as find plus a person.
- **(c) Start early and pop.** Speculative read-only bubbles from the first hint, popping the wrong
  ones. _Against:_ with no action or target there is nothing to start from, which is what Braden
  objected to; wrong bubbles cost real usage, and a popped bubble may already have changed the
  screen.

**Proposal only (a hybrid), revised for the product requirement:** since the orchestrator is
already asked continuously, `hold` is just one of its answers (the one-token `keep`). Each answer
also carries an **intent slip**: `action` and `target`, each filled or empty. **Session code, not the
model, starts the bubble as soon as both are present**, with no steadiness wait, and updates or pops
it if newer words change either field. That costs no extra model calls, keeps the language judgement
(including "that wasn't for me") in the model, and keeps the start rule in plain code that tests can
pin. If the slip stays incomplete, Tandem **acts on its best guess and says what it was** when
the step is reversible; for an irreversible step it shows an approval bubble. With only an action, the session may prefetch cheaply (warm a bubble
session, take a fresh frame, run a read-only lookup) but starts no bubble and changes nothing on
screen. Irreversible steps follow the approval rules.

_Against the proposal:_ starting at once means more bubbles popped when early words were misheard
(Parakeet rewrites early words in long sentences), each costing some subscription usage; the popped
count is measured. And a slip of action plus target does not cover every request. "Make it shorter"
has no new target (it is an `add` to an existing bubble, which the slip must allow), and "find the
invoice and send it to finance" is two actions in one goal (one slip with the first action and the
goal text, or one bubble per action?).

**How often to decide.** Prefill costs the same in every option, since every settled word already
goes into the model's memory; what changes is how many decodes run per second of speech.

| Rate                                                            | Decodes per speaker               | Feel                                                                         | Cost on the cluster                                                                                                                               |
| --------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per phrase or clause, plus at once on a correction word         | about one every 1.5–3 s of speech | Acts at each clause; a bubble can start a second or two into a long sentence | Close to the spike's load, which decided at pauses of callers talking nonstop: about 16 callers under 500 ms on 8B                                |
| Every ~0.5–1 s of speech, plus correction words                 | 1–2 per second                    | Smooth; ideas caught within a second even with no clause boundary            | About 2 to 4 times the spike's decode load; with `keep` costing one token, likely 8 to 12 callers per mini on 8B, more on 4B (unmeasured)         |
| Per settled word, each new decision cancelling the previous one | ~2.5 per second at speaking pace  | Fastest possible reaction; many decisions cancelled mid-decode               | About 5 to 8 times the spike's decode load; likely only a handful of callers per mini on 8B; 4B is the realistic model for this rate (unmeasured) |

Recommendation: start per clause plus correction words, with a 1 s cap so a long clause still gets
a decision every second (the second row's behaviour only when there is no boundary). Move toward
per word only if measured capacity allows it. The rate is a tuning detail for the spike.

**Unstable early words.** Parakeet re-reads the audio every 300 ms and rewrites early words in a
long sentence (the spike's p95 of ~1,050 ms for a word to settle comes from those rewrites). The
call splits the transcript in two:

- **The stable prefix:** words unchanged across two re-reads (about 600 ms). Only these go into the
  model's append-only memory. When a re-read changes a word already there, the cache is cut back to
  the last unchanged token and refilled, which costs only the tail.
- **The volatile tail:** the newest words, re-sent as a short suffix with each decision and marked
  as tentative. A correction word in the tail still triggers a decision at once.

Every decision records how much of the stable prefix it used. If a later re-read changes a word
inside that span, the call decides again and the session replaces the earlier action. Actions taken
on tentative words must be reversible; irreversible ones need a clear instruction on settled words
or a spoken yes.

**Replacing an action.** Every action carries a decision id, and a newer decision about the same
bubble supersedes the older one:

- a superseded `start` whose bubble has not run a step yet is cancelled silently; one that has run
  steps is popped, with a session-log line;
- a superseded `add` not yet delivered is dropped; one already delivered is followed by an `add`
  that corrects it;
- `steer` cancels work, so a wrong one costs the most. The spike's busy-board misses were all `add`
  read as `steer`, and deciding more often gives that misread more chances; evals must cover it at
  the chosen rate (open question 17);
- a `reply` shown on screen is replaced by a newer one; when and whether it is spoken is open;
- an approval bubble updates with the words or pops, like any bubble.

**Model (open: which one).** The design does not depend on which model wins. Whatever runs the
orchestrator must: keep one slot per caller with its prefix cached, so words can be appended as they
settle and cut back on a rewrite; take a forced start to its reply (the tool-call opening) so it can
only pick an action; answer `keep` in one token; and decode the action name fast enough at the
chosen decision rate and caller count. Candidates:

- **Qwen3-8B (Q4)**, measured in the spike below; the current default.
- **Qwen3-4B**, measured on the small board only; more callers per mini.
- **Qwen4-35B-A3B**, a new candidate: a mixture-of-experts model that, as its name says, holds about
  35B weights and uses about 3B per token. Its facts and the memory situation on each mini are on
  Braden's notes page under "Could we use Qwen4 for the orchestrator?". Not measured here.

The choice is open question 1, settled by the same tests for each: first token and action name with
words streamed in, the busy-board add-versus-steer test, and callers per mini at the chosen rate.

The spike's setup: Qwen3-8B (Q4) on a llama.cpp server, one slot per caller (16 slots on a mini),
fed each word as it arrives. The reply is forced to start with the tool-call opening, so the model can only
pick an action. **The session acts on the action name as soon as it is decoded** and the arguments
follow; for `steer` that means the bubble's slice is cancelled before the fix text is complete.
Arguments stay short, because the full tool call is what slows down first under load. Speech-to-text
runs on the same box's CPU, so a call is one hop.

Measured (50 runs per condition; small board 730 tokens, busy board 1,800 tokens):

| Qwen3-8B, time to first token            | Small board | Busy board    |
| ---------------------------------------- | ----------- | ------------- |
| Cold                                     | 652 / 688   | 1,456 / 1,534 |
| Board kept in memory, words not yet seen | 101 / 113   | 106 / 109     |
| Words streamed in as spoken              | 60 / 60     | 64 / 65       |

With words streamed in, the model reads only about 15 tokens at decision time (by the server's own
counters). The action name is ready at 79 / 98 ms and the full tool call at 441 / 756 ms. The right
action was chosen 100% of the time on the small board and 90% on the busy one; every miss was "add
to payments" read as `steer`, which would interrupt a bubble that should only have been told more,
so the evals must cover add-versus-steer on busy boards. Qwen3-4B, streamed: first token 42 ms,
action name 56 / 67, full call 301 / 413, 100% right on the small board; it is the option for more
callers once it passes the busy-board test.

**Capacity on one mini** (every caller talking nonstop with 1 to 4 s pauses, p95): Qwen3-8B first
token is 86 / 116 / 192 / 289 / 533 / 698 ms at 4 / 8 / 12 / 16 / 24 / 32 callers, and its action
name 432 ms at 16. Qwen3-4B's first token is 369 ms at 32 callers and its action name 408 ms at 24.
So the 500 ms bar is reached at about 16 callers on 8B and about 24 on 4B. The full tool call slows
much sooner (8B: 1.3 s at 8 callers). Speech-to-text caps a mini at about 8 people talking at once,
so in practice one mini serves one rollout group.

**Boxes.** mini-1 runs the orchestrator and speech-to-text. mini-4 can be a second orchestrator once
memory is freed (it runs two large llama-servers and is already swapping). mini-2 (Holo, GPU 88 to
98% busy) and mini-3 (camera vision) stay as they are. tf-ai-02, tf-ai-01 and the CPU-only Ollama VM
are not suitable, and vLLM is out with no free NVIDIA GPU.

**Running it.** launchd services with KeepAlive; an outbound wss bridge from the box to TruSphere,
like the click-finder worker; callers stay on the same slot so their cache survives; health checks
and `/metrics` in Grafana with an alert on p95 time to first token; fall back to the subscription
path when a box is full or down; never log transcripts.

**Through TruSphere.** One live connection per user, granted and relayed by TruSphere the way Gemini
Live sessions are (#186). The click finder's TruSphere lane serves one lookup at a time for
everyone; calls need their own concurrent lane. The grant carries the rollout list. Users on our
network may later get a direct path, as the click finder has.

**Speaking back.** `reply` text is spoken with Kokoro, self-hosted (where it runs is open
question 3). Its text feeds the echo filter.

**Relevance, borrowed from Nova Control.** Nova's gate (`bridge/src/novacontrol/relevance.py`) is a
cheap rule pass, then a model: drop hesitations and one-word acknowledgements unless it just asked a
question, drop echoes of its own speech (word overlap with what it last said), then ask the model
with one of two prompts, "mid-turn" (is this steering the current task, or someone else, TV or
thinking aloud?) and "after reply" (is the owner talking to the assistant or to someone in the
room?). Unreachable model: fall back to cue words. Tandem keeps the rule pass as code and the two
prompts as guidance for `ignore`, on both paths. Nova's ~110 ms is for `qwen2.5:1.5b` on CPU on its
own machine, behind a wake word; a reference, not a target.

Hard cases to keep in the test set: a question to a family member in the room; dictating a message
to someone else while the pill listens; "tell her I'll be late" (for Tandem, about someone else);
TV dialogue that sounds like a command.

**First acknowledgement.** The pill's status changes the moment actionable words are heard, with no
model. A decision mid-speech follows a stable word by the action-name time (79 / 98 ms on 8B at
light load) plus the network, so a bubble can start while the sentence is still going. Home to
TruSphere
measured 40 ms per request on an open connection; an outside user through TruSphere to the cluster
and back is estimated at 80 to 150 ms per decision.

## Fallback: events on the user's subscription

When TruSphere refuses a call (cluster busy, down, or the user not on the rollout list) or the
connection drops, the session runs the earlier design for as long as needed:

- **Hearing** moves to the Mac: local Parakeet through `SpeechService` if installed, else Apple
  `SpeechTranscriber` as today (open question 4). The session keeps the transcript it was shown, so
  a drop mid-sentence continues where it was.
- **Decisions.** Per-word decisions would cost too much on a subscription, so the fallback asks
  the model about once a second while words are changing, and at once on a correction word. It
  never waits for a pause. Each ask sends one packet: the rules (cached by the provider), the board,
  the last ~30 s of transcript, a one-line screen summary and what changed. It answers with the
  same actions, newer answers replace older actions the same way, and approval works the same.
- **Model.** A fast hosted model on the user's own subscription: Haiku through Claude, Gemini Flash
  through Antigravity, or a GPT mini through Codex. One warm, reused provider session, because agent
  providers cost seconds to start one (doc 20). In today's code a provider session belongs to a
  thread, so it runs on an internal, hidden thread used only as transport (open question 12). The
  model answers with one tool call (`tandem_orchestrate`, backed by a `TandemSession` method). Asking
  about once a second, and only while words change, is the usage control.
- **Decision engine as the board judge (candidate).** TruSphere's decision engine (Kev's "System
  One", `apps/server/src/bots/Kev.ts`, `KevBinding.ts`; Hub tool in #229), now on in production, can
  answer the board question itself: given the board and the new event, `leave`, `merge`, `pop` or
  `start`, and whether the event is about each bubble. Measured 2026-12-29 on production TruSphere
  with Braden's binding, five boards of two bubbles (one armed, one not) plus a new utterance, one
  call each with three questions, about 293 input tokens and $0.00003 per call: **5 of 5 correct;
  round trip 304 / 351 / 470 ms (min / median / max) warm, 659 ms on a cold connection**; signing
  adds 5 ms or less. That beats the subscription model's target, so on the fallback the judge
  decides board actions and the subscription model is asked only for text (`add`, `steer`, `reply`).
  Five cases is a small sample, and the times are round trips only: TruSphere passes OpenRouter's
  reply through with no `Server-Timing`, so the model's own share is unknown (TruSphere could add
  it). Limits matter: TruSphere allows 60 calls a minute per person and 20 a minute per
  `X-Kev-Bot` label, and every agent call uses `hub-agent` today, so Tandem needs its own label or
  a raised per-label limit. At about once a second it stays within those limits and its 0.3 to
  0.5 s round trip. It fails open: no answer means the subscription model
  decides (open question 11).
- **Last resort.** If the subscription model is slow or near its limit too, the transcript goes to
  today's Tandem thread as in doc 21.

Bubbles, the board and the queue do not change between paths. Which path is live is shown on the
pill and logged.

## Bubbles (decided: a bubble kind of thread)

**What a bubble is.** A thread of a new kind, `kind: "bubble"`, from the start. It runs on the same
engine as every thread (provider sessions, persistence, resume, transcripts, tool fences), with the
planner model on the user's subscription and the Tandem rules. It is owned by the Tandem session
and shown on its board: hidden from the sidebar, no notifications, no task-ping watching, cheap to
create. To beat provider startup cost the session keeps one warm bubble ready and starts the next
when it is taken.

**Why a kind and not a hidden thread.** Bot chats are today's precedent for threads that behave
differently, and they are told apart only by an id prefix (`isPersistentBotChat`, `thread:bot:`),
checked separately in the web sidebar, command palette, composer menus and elsewhere. Each place
that forgets the check is a bug. `kind` is a field on the thread shell in `packages/contracts`
(default `"thread"`), so every projection, query and client filters on one value, and a new thread
feature has to decide what it does with bubbles.

**First-class operations**, all `TandemSession` service methods (so MCP tools and scheduled tasks
reach them) recorded as thread events:

- **Approval for irreversible tools.** A bubble runs reads, prep and reversible actions freely.
  Irreversible tools run only with an approval on record, issued by the session from a clear,
  completed instruction or a spoken yes to its approval bubble (see "Irreversible steps and
  approval"). Screen clicks cannot be classed exactly (open question 9).
- **Merge.** Two bubbles have the same goal when the orchestrator says so. The older one (or the one
  further along) survives; the other's findings go to it as one steer, and the other pops. Findings
  are short notes the bubble wrote (what it opened, what it found, a draft it prepared), not its
  transcript.
- **Pop.** Later words contradict a bubble's goal: it stops at once if it holds the lease
  (out-of-band `cancel`), else its run is interrupted. Without an approval it did only reversible
  things; the screen is left as it is. The thread is archived and the session log gets one line:
  when, the goal, and why it popped.
- **Promote.** A bubble that starts lasting work becomes a normal, visible thread: it changes code
  or opens a worktree, starts a long task, links a pull request, delegates, or the user asks to
  reopen it. Promotion flips `kind` to `"thread"`, gives it a title, and from then on every thread
  feature applies. It is one-way; the way out of a promoted thread is the normal archive, and the
  board shows it as promoted with a link.
- **Land.** A bubble with its answer either acts (with an approval if the step is irreversible,
  through the queue) or
  reports it with `tandem_speak_reply`, tagged with its id. The report is an event: the orchestrator
  decides what is shown and spoken.
- **Correct.** A `steer` action cancels the bubble's slice and restarts its run with
  `mode: "restart"`, carrying the correction and the bubble's findings.

**The session log** is a small persisted file next to the ledger (`<stateDir>`), one line per
bubble that popped, merged or was promoted: ids, time, goal, outcome. It holds no transcript.

### Every thread feature, and the rule for bubbles

This is where the bugs will hide. Each feature filters on `kind`; the default for an unlisted
feature is "bubbles excluded until promoted".

| Thread feature                                                                    | Rule for a bubble                                                                                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar, thread lists on all four clients, command palette, home and recent lists | Hidden. Shown only on the Tandem board, with a link that opens its transcript read-only.                                                          |
| Search (`ThreadSearch`, `t3_thread_search`)                                       | Excluded by default; included only when the search asks for bubbles (the board's own search).                                                     |
| `t3_thread_list` / `t3_thread_read` / `t3_thread_send`                            | Not listed. Readable by id. An agent's send to a bubble is delivered through the session as an `add`.                                             |
| Sharing (Ping shares, guest share links)                                          | Sharing promotes the bubble automatically, then shares.                                                                                           |
| Archive                                                                           | Popped and merged-away bubbles are archived automatically. Archived bubbles never appear in the archive list; the session log is their record.    |
| Settle, snooze, pin, active ordering, auto-settle                                 | Not applied: the board owns a bubble's state. Promotion starts it as an active thread.                                                            |
| Unread and last-visited markers                                                   | Not tracked.                                                                                                                                      |
| Notifications (desktop, mobile push, run-finished and input-needed alerts)        | None. A bubble that needs input sends a bubble report to the orchestrator instead.                                                                |
| Tandem task-ping watcher (`pingsOf` / `onPing`)                                   | Not watched: the session already gets every bubble report. Ledger tasks link promoted threads, which are watched as today.                        |
| `delegate_task` and subagents                                                     | A bubble delegating is lasting work: it is promoted first, then the delegate links to the promoted thread. A bubble is never a delegation target. |
| Pull request and issue linking                                                    | Linking promotes the bubble first.                                                                                                                |
| Worktrees, branches, code changes, checkpoints                                    | Bubbles run in the scratch project. Opening a worktree or changing code promotes. Checkpoints work as on any thread.                              |
| Thread groups (`t3_thread_group`, the Tandem group)                               | Not a group member; the board is the grouping. Promoted threads join the Tandem group.                                                            |
| Title generation                                                                  | Skipped; the orchestrator's one-line goal is the title. Promotion generates a real title.                                                         |
| Forks, handoff, transfer, move to another environment                             | Promotes automatically, then proceeds.                                                                                                            |
| Scheduled tasks                                                                   | A scheduled task aimed at a bubble promotes it automatically.                                                                                     |
| Provider limits (`limitRecovery`)                                                 | A bubble that hits a limit sends a report; the orchestrator decides (wait, pop, or tell the user). No automatic limit recovery flow.              |
| Memory monitor and heavy-run queue                                                | Apply as to any run. Board shows the state.                                                                                                       |
| Problem reports                                                                   | Included, marked `kind: "bubble"`.                                                                                                                |
| `t3_thread_send` forwarding gate (pill message id counts as the user's)           | Unchanged: messages the session sends carry pill message ids, so a bubble's allowed forward still counts as the user's.                           |
| Product analytics                                                                 | Counted as bubbles, separately from threads.                                                                                                      |
| Bot chats                                                                         | Unrelated kind. Bot chats keep their own rules.                                                                                                   |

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
- **Order.** Corrections first, then approved actions, then the rest, first come first served
  within each.
- **The pointer.** Borrowed per lease and restored when no bubble is waiting, so the cursor does not
  fly home between interleaved slices.
- **The user always comes first.** The queue holds bubbles, never the user. Moving the mouse or
  typing hands control back at once, as today (`stopped: "user-input"`), and the queue resumes only
  when the user is idle. Typing in the pill never queues.

**One constraint the queue rests on.** The helper's stdin loop (`DesktopControl.swift`) handles one
request and waits for it to finish before reading the next, and the server's `request` holds a
one-permit lock for the whole exchange. So every server-to-helper op, `ack` included, waits behind
a running `act` (on the server's lock, so the 5 s `ack` timeout does not start until it is sent).
Doc 21's "acks never wait behind a running batch" is stale. Today only the helper itself (pill
events, the user's keys and mouse) can stop a batch mid-flight. Two fixes, both needed: short
slices, and a second reader for a `cancel` op that sets `StopSignal` from the server.

## Tidy screen and the board

The pill and the screen replace the chat: live status, the current answer, and the board (each
bubble's goal and state). Each reply and callout carries its bubble id. When a `reply` action says
the subject changed, the session clears the answer card and that bubble's callouts (an empty
`answer`, and `clear` for its ink ids). The board is also a client view on every surface, reading
the session's state over the existing connection, so a phone can watch and stop bubbles remotely.

## Today's Tandem-thread plumbing: replaced and reused

| Today                                                                                                                                               | In the live session                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The pill's thread: `pillThread`, `session`, `savedSession` / `saveSession`, `Turns.launch` in the scratch project, `joinPill`                       | **Replaced** by `TandemSession`. Bubble threads are launched the same way.                                                                                             |
| `onPrompt`, `dispatchUtterance`, `onUtterance`, `pillMessage` markers; Apple `SpeechTranscriber` and `VoiceEndpointing.swift` for Tandem            | **Replaced.** Audio goes to the call; on the fallback, to local hearing with session event cutting. Only actions reach threads.                                        |
| The "…" wait and nudge (`setWait`, `askLater`, `CLARIFY`)                                                                                           | **Removed.** Nobody waits on a half-sentence.                                                                                                                          |
| `requests`, `routed`, `generationOf`, `Turns.unread`                                                                                                | **Per bubble**, inside the queue.                                                                                                                                      |
| Task pings via `turns.ping` into the pill's thread                                                                                                  | **Go to the board**; the session wakes a bubble only if the orchestrator decides to. A ping no longer costs a turn.                                                    |
| `LiveVoiceBridge` and the helper's Gemini Live client (#186)                                                                                        | **The pattern is reused** for the call: helper-held live connection, TruSphere grant and relay, resumption, usage counts. Gemini Live itself stays on the thread path. |
| `pillRules`, `ContextEpoch` resends                                                                                                                 | **Reused** for bubble threads, minus the voice-draft rules.                                                                                                            |
| `MacHelper` and every helper op, `desktop_observe` / `desktop_act` / `desktop_step`, `Steps.ts`, `Actor.ts`, `ClickFinder.ts`, core tools, routines | **Reused**, behind the lease.                                                                                                                                          |
| `tandem_speak_reply`, `answer`, reader card, ink                                                                                                    | **Reused**, tagged by bubble.                                                                                                                                          |
| `StopSignal`, the user's stops (`onStop`, `stopThread`)                                                                                             | **Reused.** A stop stops every bubble. Speech stops only by explicit stop.                                                                                             |
| The `tandem.voice` timing log                                                                                                                       | **Reused**, extended with event, action and bubble timings (ids and timings only).                                                                                     |
| Task ledger                                                                                                                                         | **Reused** as the board's durable part: long bubbles become tasks.                                                                                                     |
| `t3_thread_send` forwarding gate (pill message id)                                                                                                  | **Reused**: messages the session sends to bubbles carry pill message ids, so a bubble's forward still counts as the user's.                                            |

## Data model

Session state is in memory, per server. Long bubbles move into the ledger, which is persisted; a
restart loses the live board but not threads or tasks.

```ts
type TandemSessionState = {
  path: "call" | "fallback" | "thread";
  call?: { grantId: string; connectedAt: number }; // the live connection, when on the call
  transcript: Array<{ text: string; at: number }>; // as shown; the fallback cuts events from it
  pending?: { eventId: string; sentAt: number }; // a fallback packet that may still be replaced
  bubbles: Map<string, Bubble>;
  queue: Array<QueueEntry>;
  lease?: { bubbleId: string; since: number };
  shown?: { bubbleId: string; text: string; inkIds: Array<string> };
  lastSpoken?: string; // for the echo filter
};

type Bubble = {
  id: string; // "b-<uuid>"
  goal: string; // one line, orchestrator-written
  threadId: ThreadId; // a thread with kind: "bubble", the record
  events: Array<string>; // the events it came from
  state: "preparing" | "waiting" | "driving" | "landed" | "popped";
  pending?: {
    tool: string;
    what: string;
    to: string;
    approval?: "instruction" | "spoken-yes";
  };
  findings: Array<string>; // short notes, shared on merge
  plan: Array<DesktopStepInput>; // next steps, described targets
  planFrameAt?: number;
  mergedInto?: string;
  taskId?: string; // ledger task, once it is a long job
};

type QueueEntry = {
  bubbleId: string;
  kind: "correction" | "approved" | "other";
  enqueuedAt: number;
};

type TandemEvent =
  | {
      kind: "clause" | "tick" | "correction"; // what triggered a decision
      id: string;
      text: string;
    }
  | { kind: "bubble-report"; id: string; bubbleId: string; text: string };

// Proposal only (open question 18): every answer carries the intent slip; session code starts a
// bubble once both fields are filled and steady.
type Answer = {
  actions: Array<Action>;
  slip?: { action: string | null; target: string | null };
};

type Action =
  | { kind: "start"; goal: string }
  | { kind: "add"; bubbleId: string; text: string } // next safe step
  | { kind: "steer"; bubbleId: string; text: string } // conflict: cancel and restart
  | { kind: "merge"; into: string; from: string }
  | { kind: "pop"; bubbleId: string }
  | { kind: "reply"; text: string; subjectChanged?: boolean } // brief, shown and spoken
  | { kind: "ignore"; reason: "filler" | "echo" | "side-talk" | "tv" };
```

The board, event and action contracts go in `packages/contracts` so every client can show the board.

## External dependencies

- **Our AI cluster:** mini-1 (M5 Pro, 64 GB) with Parakeet TDT v2 on CPU and the orchestrator
  model on llama.cpp (Qwen3-8B Q4 with 16 slots in the spike; the model is open); mini-4 as a second
  box once its memory is freed.
- **TruSphere:** call grants (the rollout list), a concurrent live relay lane, refusals when full.
- **The user's subscription:** every bubble, and the fallback orchestrator.
- **Kokoro** for speaking back; **local Parakeet** (`SpeechService`) or **Apple
  `SpeechTranscriber`** for fallback hearing.
- **Decision engine (candidate board judge on the fallback):** TruSphere's, through the existing
  Kev binding and #229's tool; needs a signed-in server, its own `X-Kev-Bot` label, and fails open.
- **Holo click finder:** direct URL or through TruSphere, as today.

## How we will know it works

Scripted live set on the Mac, recorded, baseline first (today's thread path), then each phase. All
times from the helper's monotonic clock and the `tandem.voice` log.

| Measure                                                   | Target                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| First acknowledgement (pill state) after actionable words | under 500 ms                                                             |
| Word spoken to word in the call's transcript              | spike: ~100 ms p50 (p95 ~1,050 with rewrites)                            |
| Stable word to decision applied, on the call (mid-speech) | not measured; target p95 ≤ 500 ms at the chosen rate                     |
| Action name decoded (8B, spike's test)                    | spike: 79 / 98 ms; ≤ 500 ms p95 up to 16 callers                         |
| Irreversible steps run without the user wanting them      | 0; counted from the scripted set                                         |
| Approval bubbles shown, approved, ignored                 | reported                                                                 |
| Callers per mini at the chosen decision rate              | not measured; per-clause close to the spike's ~16 on 8B                  |
| Actions replaced or bubbles popped by newer words         | reported; watched for churn                                              |
| Correction word to `steer` applied, on the call           | not measured                                                             |
| Right action on a busy board                              | spike: 90% (misses were add read as steer); target set from a larger set |
| Concurrent calls per mini                                 | spike: ~8 talking at once (speech-to-text), ~16 (8B model)               |
| Outside user through TruSphere                            | not measured; estimated 80–150 ms per decision                           |
| Board judgement on the fallback (decision engine)         | measured: 351 ms median warm, 5 of 5 correct                             |
| Text actions on the fallback (subscription model)         | p50 ≤ 0.8 s, p90 ≤ 1.5 s (unmeasured target)                             |
| Share of speech on the fallback, and why                  | reported, not targeted                                                   |
| Correction to wrong bubble stopped                        | p90 ≤ 0.5 s if driving, ≤ 1.5 s otherwise                                |
| Addition delivered to its bubble                          | p90 ≤ one slice                                                          |
| Clicks and navigation, sends, on-screen answers           | doc 21's targets hold                                                    |
| Agent turns started by drafts                             | 0                                                                        |
| Filler replies ("Listening.", "…")                        | 0                                                                        |
| Interrupts that were not conflicts                        | 0                                                                        |
| Side talk acted on (outward)                              | 0; any action ≤ 1 in 20                                                  |
| Relevant steering dropped                                 | ≤ 1 in 20                                                                |
| Wrong early actions                                       | ≤ 1 in 20 (doc 21's bar)                                                 |
| Replies still on screen after a subject change            | 0                                                                        |
| Turns started by task pings                               | only when the orchestrator chose one                                     |
| Utterances that fell back to the thread path, and why     | reported, not targeted                                                   |

Unit tests where the logic is pure: event cutting, action handling, merge and pop, lease order, the ping dedupe.
Evals for the orchestrator's prompt and `tandem_orchestrate` description, per `evals/README.md`,
with the hard cases above.

## What this reverses

Doc 21 says "Not built: a side model that decides on its own" and keeps the pill silent; the
orchestrator is that side model, and it may speak. Doc 21's interrupt rules are replaced. Doc 19's
"the pill's thread" becomes the session. Those pages are rewritten when the matching phase ships,
not in this design PR.

## Migration and phases

The session runs alongside today's Tandem thread behind one server setting (`tandemLiveSession`,
default off, with controls on every client like the other Tandem settings), and TruSphere's call
grant decides who gets the cluster path: Braden and a few others first, then wider. Off, nothing
changes. On without a grant, the session uses the fallback. Speech the session cannot handle goes to
today's thread path. The thread path is removed only when Braden decides. Braden asked for the
phases in this doc; each ships behind the setting and a person turns it on.

0. **Stop the ping flood**, on today's path. A first sighting of a merged or closed PR is not news;
   seed `pullRequests` from current snapshots at startup (or persist it) so a restart does not
   re-sight everything. Keep `updatedAt` in the key, so checks failing a second time still ping.
   Failing test first.
1. **The call, for the first few.** mini-1 with Parakeet TDT v2 and the chosen orchestrator model
   (Qwen3-8B with 16 slots unless another candidate wins the tests), launchd,
   an outbound wss bridge to TruSphere, Grafana metrics. TruSphere grants and relays calls. First,
   measure what the spike could not: the real outside path through TruSphere, real microphones and
   accents, speech-to-text and the model loaded together, live partials whose words change feeding
   the model, Qwen3-4B on the busy board, capacity on an otherwise empty box, MLX or speech-to-text
   on the GPU, echo cancellation before Tandem speaks, and callers per mini at each decision rate
   (per clause, every 0.5–1 s, per word) with `keep` as one token.
   `TandemSession` shows the transcript and applies `reply` and `ignore`; a clear request goes to
   today's planner thread as a single bubble. Measure every call-path row in the table above.
2. **Actions and the fallback.** All actions, explicit-stop-only interrupts, `steer` as cancel and
   restart, the helper's `cancel` reader, subject-change clear, pings to the board. The fallback
   path (local hearing, asks about once a second while words change, the warm subscription model)
   behind the same actions. The tool classes and the approval check.
3. **Bubbles.** The `kind: "bubble"` thread with every row of the feature table, a warm spare,
   approval bubbles, merge, pop, promote, the session log, findings,
   landing, ledger tasks for long jobs. Board views on all clients.
4. **Control queue.** Lease, slices, per-lease pointer, pre-planned described steps with re-look,
   parallel non-screen work.

## Decided

- Tandem leaves the thread: "Tandem becomes an always-on live session whenever it's active, hosted
  by the Hub's server." Migrated behind a setting.
- Still open: when there is enough to start a bubble (question 18) and the orchestrator model
  (question 1); the design is independent of which model wins.
- The main path is a phone-call-style session on our AI cluster: self-hosted streaming
  speech-to-text and a small self-hosted orchestrator model with incremental prefill, reached
  through TruSphere over one live connection.
- North star: build it so well that it feels like talking to a human.
- Design principle: every bubble, status, answer and callout appears next to the thing it is
  about; approval bubbles are one case.
- Nothing waits for the user to stop talking: no end-of-speech detection anywhere. The pause
  question is closed; the decision rate is a spike tuning detail.
- Live decisions: the orchestrator acts on the live transcript while the user speaks; newer words
  replace older actions.
- Irreversible steps: a clear, completed instruction is the approval; an approval bubble, answered
  by voice and shown in advance, only when Tandem is not sure; enforced in the tool layer.
- Bubbles' heavy work stays on the user's own subscription models, in threads.
- The fallback, when the cluster is busy or down, asks a warm fast model on the user's
  subscription about once a second while words are changing.
- The orchestrator decides conflicts; on the call, corrections cut in mid-sentence.
- Product requirement: helpful first; a gate must protect something real (see "Every gate, and what
  it protects").
- Superseded, pending open question 18: "bubbles start mid-sentence as soon as a clear idea
  appears."
- Rollout: Braden and a few others first, then wider.

## Open questions for Braden

1. **Cluster sizing:** one mini holds about 8 people talking at once (speech-to-text) and about 16
   callers under 500 ms (8B model). Is that enough for the first group, when do we free mini-4, and
   is p95 settled-word-to-action ≤ 500 ms the bar for widening the rollout? And which orchestrator model:
   Qwen3-8B (measured), Qwen3-4B (more callers, once it passes the busy-board test) or
   Qwen4-35B-A3B (new candidate; memory per mini on the notes page), judged by the same tests?
2. **Who holds the call's connection:** the Mac helper (recommended, as for Gemini Live, so audio
   stays off the server's request lane; Windows has no pill yet) or the server?
3. **Where Kokoro speaks from:** on the cluster inside the call's audio, or on the Mac?
4. **Fallback hearing:** require local Parakeet (about 0.7 GB) for everyone on the session, or fall
   back to Apple `SpeechTranscriber` when it is not installed?
5. **What is shared on merge:** short findings notes (recommended), the survivor reading the
   other's thread, or prepared screen state only?
6. **Queue fairness:** corrections first, then approved actions, then the rest is the proposal. Slice length?
   Should a bubble that has waited long jump ahead?
7. **Limits on speculative bubbles:** a cap on live bubbles, or none?
8. **Default fallback provider:** Haiku where available is the suggestion. Order of preference when
   someone has several subscriptions?
9. **Irreversible screen actions:** the tool-layer check covers tools that are classed; a click on a
   Send button cannot be classed exactly from the click. How should approval cover sends, deletes
   and purchases done on the screen? At stake: an irreversible step run with no approval, against
   blocking clicks that only navigate.
10. **When Tandem speaks back:** whether and when replies are spoken, given it never waits for the
    end of speech. At stake: talking over the user, being cut off by someone else's voice, and
    hearing itself (echo cancellation is needed before it speaks). And a timed fade for replies on
    screen, in addition to clearing on subject change?
11. **The decision engine on the fallback:** make it the board judge (measured 351 ms median warm,
    5 of 5 correct on a small set), with a Tandem `X-Kev-Bot` label or a raised limit, after a larger
    labelled set? Or send every event to the subscription model?
12. **The fallback model's transport:** accept a hidden internal thread for its provider session,
    or build a thread-less provider session first?
13. **The live board after a restart:** acceptable to lose it (threads and ledger tasks survive), or
    persist a board snapshot?
14. **Audio to our cluster:** any notice on the pill while a call streams (Gemini Live shows "To
    Google")? This would be new, so it is not in the design unless you ask.
15. _Closed:_ how long a pause ends a message is not needed, and the decision rate is a spike tuning
    detail.
16. **The promotion triggers:** code changes or a worktree, a long task, a linked pull request, a
    delegate, or the user asking to reopen it. Anything to add, and what counts as "long"?
17. **`steer` on tentative words:** decisions mid-speech give the add-versus-steer misread more
    chances. The product requirement leans toward allowing `steer` from any decision and measuring
    the misread, rather than limiting it to correction words. Agree?
18. **When a bubble may start:** (a) the orchestrator decides; (b) a plain verb-plus-noun rule;
    (c) speculative bubbles popped when wrong; or the proposed hybrid, revised for the product
    requirement: the orchestrator fills an intent slip (action, target) on every answer, session code
    starts the bubble as soon as both are present and updates or pops it as words change, an
    incomplete slip is acted on as a stated best guess when reversible (an approval bubble when
    not), and an action alone allows only a cheap prefetch?
19. **Judging "clear and completed":** how does Tandem tell from words alone, without detecting the
    end of speech? "Delete the old invoices... except March" sounds complete before the qualifier.
20. **Misheard or rewritten after it ran:** what happens when speech-to-text mishears, or later
    rewrites, a clear-sounding instruction that has already run? "Brian" heard as "Bryant".
21. **Which version was approved:** if the bubble changes as the user says yes, which one counts?
22. **Which yes counts:** does any "yes" count while an approval bubble is up?
23. **Things with no on-screen target:** where do background work, the overview of all bubbles,
    Tandem's own status and general answers go?
24. **The pill's job:** what is the pill still for once answers and status move next to their
    subjects?
25. **When placement goes wrong:** the target moves, is covered or closes; a bubble lands beside the
    wrong thing; the target is on a display the user is not looking at; bubbles show during screen
    sharing.
