# Tandem as a live session: orchestrator, bubbles and one control queue

Status: design, phase 1 of the work. Nothing here is built. It starts from the code on `main` as of
2026-12-29 and the problems Braden hit with real-time voice that day. Tandem's current shape is in
[19_desktop-control.md](19_desktop-control.md), [20_tandem-planner-actor.md](20_tandem-planner-actor.md),
[21_tandem-realtime-voice.md](21_tandem-realtime-voice.md) and
[22_tandem-task-ledger.md](22_tandem-task-ledger.md).

The proposal, from Braden: Tandem stops being a thread. It becomes an always-on live session inside
The Hub's server. Voice streams into it continuously, so drafts never become turns. The session
holds the orchestrator, the bubble board and the control queue. Bubbles do their heavy work in
normal threads, which stay as the record you can open later. The pill and the screen show live
status, answers and the board, with no chat to scroll.

Decided by Braden on 2026-12-29: hearing is a fast speech-to-text model we host ourselves (on the
user's machine or on our AI cluster), and the orchestrator receives events, not tokens. Both are
written up below as decisions; the open questions are at the end.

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
   at once. Code plus a warm fast model.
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

The live session does not break this limit. It changes who waits: the user talks to a session that
is never busy, and only bubbles wait for their next step.

## Why a live session and not a thread

**Drafts stop being turns by construction.** Speech goes into the session's live transcript, not
into a thread. Nothing becomes a turn until the orchestrator answers an event with `start`, `add` or
`steer`, and events are cut at pauses, new ideas and corrections, not on every word. "Listening." replies to half-sentences have
no path to happen: there is no agent turn to reply.

**Steers stop queueing behind work.** The user never steers a busy agent. Everything they say goes
to the orchestrator, whose calls are short and never wait behind a tool. It acknowledges at once and
routes: an addition becomes a steer into one bubble at its next slice, a correction becomes cancel
and restart (`steer`), side talk is `ignore`d. The wait for a busy model still exists, but it is the bubble's,
and the user sees the session answer meanwhile.

**Interrupts become a decision, not a pattern match.** The helper no longer decides from words.
A correction word only cuts an event; the orchestrator, which sees every bubble, decides whether
anything stops.

**What it does not fix by itself.** A message end that lands mid-sentence still arms bubbles
early; the 1.1 s pause makes that rarer, and it changes only what a bubble may do, not whether it
starts. Relevance still needs the filter.

**The strongest case against.** It is a rewrite of the surface. Today the pill's thread gives
Tandem durability (event sourcing), history, remote and mobile visibility, and every provider's
plumbing for free. The session's state is in memory, so a server restart loses the live board (its
bubbles' threads and ledger tasks survive). Every client needs a board view, which is new UI on web,
desktop, `apps/mobile` and `apps/mobile-nitro`. And the warm model still needs a provider session,
which in today's code lives on a thread (see below). The answer is to migrate behind a setting with
today's thread path as the fallback, not to cut over.

## Boundaries

- **Pill (Swift helper).** Captures the microphone and streams audio to the session's hearing
  (local or cluster), shows the live transcript and status, draws. It stops deciding what words
  mean: `VoiceIntent.interrupts` shrinks to an explicit stop (a standalone "stop" or the Stop
  button).
- **Live session (`TandemSession`, a new server service next to `DesktopControl`).** One per server,
  started with Tandem, alive while desktop control is on. Holds the live transcript, the
  orchestrator, the board, the control queue and what is on screen. Publishes the board to clients.
  Its operations are service methods, so MCP tools and scheduled tasks reach them too.
- **Orchestrator (inside the session).** Code that cuts events and makes the cheap decisions
  (filler, echo, explicit stop, dedupe), plus a warm fast model that turns each event packet into
  actions. Never drives the screen, never runs a long tool.
- **Bubble.** A worker that does the task: a normal thread running the planner model with the
  Tandem rules, one per goal. It drives the screen only through the control queue. Its thread is the
  record.
- **Control queue (in the session, in front of `DesktopControl.act`).** Owns the screen lease and
  slices.
- **What the server enforces.** Stops, the lease and, as today, the `t3_thread_send` forwarding
  gate. Outward GUI actions before "finished" stay agent policy, as in doc 21, which rejected a
  global blocker in the helper. A server gate for them would be a new safeguard (open question 9).

## Hearing (decided)

A fast speech-to-text model that we host ourselves, with no cloud speech vendor. Gemini Live (#186)
is not the session's input; it stays as today's optional pill voice on the thread path. The
transcript updates live as words arrive. A message ends after about a 1.1 s pause, Nova Control's
setting, which leaves room for "uh" and "um" thinking pauses (today's endpointer ends at 600 ms
after a period).

The model is Parakeet, as in Nova Control (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` there, about
0.1 to 0.3 s per finished request on its machine). The Hub already ships a local Parakeet: the
server's `SpeechService` (`apps/server/src/speech`) streams audio with partial text for composer
dictation, and its default model is `parakeet-unified-en-0.6b` (Q8 GGUF, 731 MB; the catalog's
benchmark is 1.2 s per 30 s of audio accelerated, 2.1 s on CPU). Tandem's hearing reuses that service
and its model store rather than adding a second runtime. Kokoro is installed the same way, for
speaking back.

Two places it can run, designed for both; the default is open question 1.

|                  | On the user's machine                                                                | On our AI cluster (the tf-ai mini boxes)                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How it's reached | `SpeechService` in the server, no network                                            | Like the Holo click finder: a direct URL on our network, or through TruSphere for remote users                                                                                                                             |
| Latency          | No network; model time only, which depends on the machine (CPU-only PCs are slowest) | Fast boxes, plus the network: small on our network, more through TruSphere's relay. TruSphere's click-finder proxy serves one request at a time for everyone; continuous audio would need its own lane                     |
| Install size     | About 0.7 GB for Parakeet, plus Kokoro, per machine, and RAM while loaded            | Nothing on the user's machine                                                                                                                                                                                              |
| Privacy          | Audio never leaves the machine                                                       | Audio leaves the machine for our cluster, never a third party. For the click finder, screen tiles stay on our network and are dropped for TruSphere targets; continuous mic audio through TruSphere is a new policy choice |
| Distance         | None                                                                                 | Users near the cluster get the LAN path; remote users go through TruSphere and pay its round trip on every partial                                                                                                         |
| Load             | Each machine pays for its own                                                        | Shared boxes must handle everyone's always-on streams at once                                                                                                                                                              |

The session sees one interface either way (live partial text in, an end-of-message signal), so the
choice is a setting, and a machine can fall back from one to the other.

## Events, not tokens (decided)

The orchestrator never sees the token stream. Plain session code, no model, cuts the live transcript
into **events** at:

- a natural pause,
- a new idea (a clause boundary that starts a new request),
- a correction word ("no", "not", "wait"); this cuts an event, it does not interrupt anything,
- the end of a message (the 1.1 s pause).

Each event sends **one packet** to the warm orchestrator session:

1. the rules (unchanged between packets, so the provider's prompt cache holds them),
2. the bubble board,
3. the last ~30 s of transcript,
4. a one-line summary of the screen,
5. the new event.

The orchestrator replies with **structured actions**: `start` (a bubble), `add` (to a bubble at its
next safe step), `steer` (a conflict: cancel the bubble's slice and restart it with the fix),
`merge`, `pop`, `reply` (a brief answer, shown and spoken), `ignore`. **Bubble reports are events
too**: a bubble that lands, fails, or needs a decision sends an event, and the orchestrator decides
what the user hears.

Optional speed trick: send the packet early, when a pause starts, and replace it if the user keeps
talking. A replaced packet's actions are dropped unless already applied; only reversible actions
(`start` an unarmed bubble, `ignore`) can apply before the pause completes.

This is also the usage control: one packet per event, not per word.

## The orchestrator

**Model and session.** Braden's direction (2026-12-29): most people already use The Hub with a
subscription (Claude, Codex, Gemini through Antigravity) and are always online, so cost and internet
access are not the constraint. The orchestrator's model is a fast hosted model on the user's own
provider: Haiku through Claude, Gemini Flash through Antigravity, or a GPT mini through Codex,
whichever they have. That is the default. No separate local model.

- **One warm, reused provider session.** Agent providers cost seconds to start a session (doc 20
  rules them out as the actor for this reason), so the session keeps one alive and reuses it. In
  today's code a provider session belongs to a thread, so the first build runs it on an internal,
  hidden thread used only as transport: the user never talks in it, and it is not Tandem's surface.
  A thread-less provider session would be cleaner and is a follow-up if the hidden thread costs too
  much. Its context stays small and rolls over at quiet moments (a new provider session bumps
  `ContextEpoch`).
- **Actions are structured.** The model answers each event packet with one tool call
  (`tandem_orchestrate`, backed by a `TandemSession` method), never free text the server parses.
- **Usage caps.** Subscriptions have limits; one packet per event (see Events) is the control.
- **The decision engine as the gate (candidate).** TruSphere's decision engine (Kev's "System One",
  `apps/server/src/bots/Kev.ts`, `KevBinding.ts`) already gates bots' proactive turns: it returns an
  engage probability and fails open. Its flag is now on in production. It is a natural first gate in
  front of the warm model ("does this event need the model?"), which saves subscription usage. A separate
  thread is adding a Hub tool for it and will report real latency; until those numbers arrive it is
  a candidate only (open question 11).
- **Fallback.** When the model is slow (no actions within a deadline) or the provider reports it is
  near its limit, the session falls back to today's path for that utterance: the finished text goes
  to the planner thread as in doc 21. Per utterance, logged, visible in the timing log.
- **Local filter, later and only if needed.** If a warm hosted session cannot meet the latency
  target, add a small local relevance filter in front of it, as Nova Control does.

**First acknowledgement.** A model reply in under 500 ms is unlikely for a hosted model even with a
warm session (unmeasured; measuring warm-session latency per provider is the first task of phase 1,
and decides whether the local filter is needed). The sub-500 ms acknowledgement is the session's
own: the pill's status changes the moment actionable words are heard, with no model. A `reply`
action, if any, follows.

**Relevance, borrowed from Nova Control.** Nova's gate (`bridge/src/novacontrol/relevance.py`) is a
cheap rule pass, then a model: drop hesitations and one-word acknowledgements unless it just asked a
question, drop echoes of its own speech (word overlap with what it last said), then ask the model
with one of two prompts, "mid-turn" (is this steering the current task, or someone else, TV or
thinking aloud?) and "after reply" (is the owner talking to the assistant or to someone in the
room?). Unreachable model: fall back to cue words. Tandem takes the rule pass as orchestrator code
(echo uses the last spoken or shown reply), and the two prompts as guidance for the `ignore`
action.
Nova's ~110 ms is for `qwen2.5:1.5b` on CPU on its own machine, on finished utterances behind a wake
word. It is not a target for a hosted model on drafts.

Hard cases to keep in the test set: a question to a family member in the room; dictating a message
to someone else while the pill listens; "tell her I'll be late" (for Tandem, about someone else);
TV dialogue that sounds like a command.

## Bubbles

**What a bubble is.** A normal thread in the Tandem group, running the planner model with the Tandem
rules, started by the session. It reuses everything a planner does today (every provider, all
Tandem tools, steering, restarts, the ledger's links and pings) and is the record the user opens
later. To beat startup cost, the session keeps one warm worker ready and starts the next when it is
taken. An in-run subagent is the alternative for small reads, but it is provider-specific and
cannot be steered or popped on its own, so it is not the default.

Threads are heavy: event-sourced history, a provider session and subscription usage each, and a
sidebar row. Mitigations: bubbles live in a snoozed group, start only on a `start` action (not per draft),
and a cap on live bubbles is open question 5.

**Before finished.** A bubble spawned on a draft is unarmed: it may read, look, search, open and
navigate, and type into a field without submitting. As today, the rules tell it so and the server
gates only `t3_thread_send` forwarding; unarmed is a label the rules and the queue read, not a new
block. The final arms every bubble whose goal it still supports.

**Merge.** Two bubbles have the same goal when the orchestrator says so. The older one (or the one
further along) survives; the other's findings go to it as one steer, and the other pops. Findings
are short notes the bubble wrote (what it opened, what it found, a draft it prepared), not its
transcript.

**Pop.** Later words contradict a bubble's goal: it stops at once if it holds the lease (out-of-band
`cancel`), else its run is interrupted. Being unarmed, it did only reversible things; the screen is
left as it is. A popped bubble's thread stays, archived with the group.

**Land.** A bubble with its answer either acts (armed, through the queue) or reports it with
`tandem_speak_reply`, tagged with its id. The report is an event: the orchestrator decides what is
shown and spoken.

**Correct.** A correction ("not that person, the other one") is a conflict. The orchestrator names
the bubble with a `steer` action; the session cancels its slice and restarts its run with `mode: "restart"`, carrying the
correction and the bubble's findings.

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
  within each.
- **The pointer.** Borrowed per lease and restored when no bubble is waiting, so the cursor does not
  fly home between interleaved slices.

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

| Today                                                                                                                                               | In the live session                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The pill's thread: `pillThread`, `session`, `savedSession` / `saveSession`, `Turns.launch` in the scratch project, `joinPill`                       | **Replaced** by `TandemSession`. Bubble threads are launched the same way.                                                  |
| `onPrompt`, `dispatchUtterance`, `onUtterance`, `pillMessage` markers; Apple `SpeechTranscriber` and `VoiceEndpointing.swift` for Tandem            | **Replaced.** Audio goes to self-hosted hearing (`SpeechService`); session code cuts events; only actions reach threads.    |
| The "…" wait and nudge (`setWait`, `askLater`, `CLARIFY`)                                                                                           | **Removed.** Nobody waits on a half-sentence.                                                                               |
| `requests`, `routed`, `generationOf`, `Turns.unread`                                                                                                | **Per bubble**, inside the queue.                                                                                           |
| Task pings via `turns.ping` into the pill's thread                                                                                                  | **Go to the board**; the session wakes a bubble only if the orchestrator decides to. A ping no longer costs a turn.         |
| `LiveVoiceBridge` (Gemini Live handoffs to the thread)                                                                                              | **Not used by the session.** Stays on the thread path as today's optional pill voice.                                       |
| `pillRules`, `ContextEpoch` resends                                                                                                                 | **Reused** for bubble threads, minus the voice-draft rules.                                                                 |
| `MacHelper` and every helper op, `desktop_observe` / `desktop_act` / `desktop_step`, `Steps.ts`, `Actor.ts`, `ClickFinder.ts`, core tools, routines | **Reused**, behind the lease.                                                                                               |
| `tandem_speak_reply`, `answer`, reader card, ink                                                                                                    | **Reused**, tagged by bubble.                                                                                               |
| `StopSignal`, the user's stops (`onStop`, `stopThread`)                                                                                             | **Reused.** A stop stops every bubble. Speech stops only by explicit stop.                                                  |
| The `tandem.voice` timing log                                                                                                                       | **Reused**, extended with event, action and bubble timings (ids and timings only).                                          |
| Task ledger                                                                                                                                         | **Reused** as the board's durable part: long bubbles become tasks.                                                          |
| `t3_thread_send` forwarding gate (pill message id)                                                                                                  | **Reused**: messages the session sends to bubbles carry pill message ids, so a bubble's forward still counts as the user's. |

## Data model

Session state is in memory, per server. Long bubbles move into the ledger, which is persisted; a
restart loses the live board but not threads or tasks.

```ts
type TandemSessionState = {
  transcript: Array<{ text: string; at: number }>; // live; the last ~30 s go in each packet
  pending?: { eventId: string; sentAt: number }; // an early packet that may still be replaced
  bubbles: Map<string, Bubble>;
  queue: Array<QueueEntry>;
  lease?: { bubbleId: string; since: number };
  shown?: { bubbleId: string; text: string; inkIds: Array<string> };
  lastSpoken?: string; // for the echo filter
};

type Bubble = {
  id: string; // "b-<uuid>"
  goal: string; // one line, orchestrator-written
  threadId: ThreadId; // the worker thread, the record
  events: Array<string>; // the events it came from
  state: "preparing" | "waiting" | "driving" | "landed" | "popped";
  armed: boolean; // true once a final still supports its goal
  findings: Array<string>; // short notes, shared on merge
  plan: Array<DesktopStepInput>; // next steps, described targets
  planFrameAt?: number;
  mergedInto?: string;
  taskId?: string; // ledger task, once it is a long job
};

type QueueEntry = {
  bubbleId: string;
  kind: "correction" | "armed" | "unarmed";
  enqueuedAt: number;
};

type TandemEvent =
  | {
      kind: "pause" | "new-idea" | "correction" | "end";
      id: string;
      text: string;
    }
  | { kind: "bubble-report"; id: string; bubbleId: string; text: string };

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

- **Orchestrator model:** the user's provider subscription (Haiku, Gemini Flash, GPT mini), through
  the existing provider adapters and one warm session.
- **Decision engine (candidate gate):** TruSphere's, through the existing Kev binding; needs a
  signed-in server and fails open.
- **Self-hosted hearing:** Parakeet through `SpeechService`, on the user's machine or on the tf-ai
  cluster (direct or through TruSphere). **Kokoro** speaks back, installed alongside it.
- **Holo click finder:** direct URL or through TruSphere, as today. TruSphere's single queue caps
  how much interleaving helps clicks.

## How we will know it works

Scripted live set on the Mac, recorded, baseline first (today's thread path), then each phase. All
times from the helper's monotonic clock and the `tandem.voice` log.

| Measure                                                   | Target                                       |
| --------------------------------------------------------- | -------------------------------------------- |
| First acknowledgement (pill state) after actionable words | under 500 ms                                 |
| Speech to live transcript (local and cluster, separately) | measured in phase 1; no target yet           |
| Orchestrator actions after an event                       | p50 ≤ 0.8 s, p90 ≤ 1.5 s (unmeasured target) |
| Correction to wrong bubble stopped                        | p90 ≤ 0.5 s if driving, ≤ 1.5 s otherwise    |
| Addition delivered to its bubble                          | p90 ≤ one slice                              |
| Clicks and navigation, sends, on-screen answers           | doc 21's targets hold                        |
| Agent turns started by drafts                             | 0                                            |
| Filler replies ("Listening.", "…")                        | 0                                            |
| Interrupts that were not conflicts                        | 0                                            |
| Side talk acted on (outward)                              | 0; any action ≤ 1 in 20                      |
| Relevant steering dropped                                 | ≤ 1 in 20                                    |
| Wrong early actions                                       | ≤ 1 in 20 (doc 21's bar)                     |
| Replies still on screen after a subject change            | 0                                            |
| Turns started by task pings                               | only when the orchestrator chose one         |
| Utterances that fell back to the thread path, and why     | reported, not targeted                       |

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
default off, with controls on every client like the other Tandem settings). Off, nothing changes.
On, pill events route to the session; any utterance the session cannot handle (model slow, near its
limit, error) falls back to today's thread path. The thread path is removed only when Braden
decides. Braden asked for the phases in this doc; each ships behind the setting and a person turns
it on.

0. **Stop the ping flood**, on today's path. A first sighting of a merged or closed PR is not news;
   seed `pullRequests` from current snapshots at startup (or persist it) so a restart does not
   re-sight everything. Keep `updatedAt` in the key, so checks failing a second time still ping.
   Failing test first.
1. **The session shell and hearing.** `TandemSession` with self-hosted Parakeet (local first, the
   cluster behind the same interface), the live transcript, event cutting, the instant pill
   acknowledgement and the board. Drafts never become turns; an end event goes to today's planner
   thread as a single bubble. Measure transcript latency (local and cluster), warm-session latency
   per provider and the decision engine's. Cost: until bubbles ship, an idle planner loses doc 21's
   early start on drafts.
2. **Orchestrator actions.** Event packets to the warm model, relevance rule pass and `ignore`,
   explicit-stop-only interrupts, `steer` as cancel and restart, the helper's `cancel` reader,
   `reply` with subject-change clear through Kokoro, bubble reports and pings as events.
3. **Bubbles.** Worker threads with a warm spare, unarmed until final, merge and pop, findings,
   landing, ledger tasks for long jobs. Board views on all clients.
4. **Control queue.** Lease, slices, per-lease pointer, pre-planned described steps with re-look,
   parallel non-screen work.

## Decided

- Tandem becomes a live session in the server, not a thread, migrated behind a setting.
- Hearing is a self-hosted fast speech-to-text model (Parakeet), no cloud speech vendor; a message
  ends after about a 1.1 s pause. Kokoro speaks back.
- The orchestrator gets events, not tokens: session code cuts events, each event sends one packet,
  the orchestrator answers with structured actions, and bubble reports are events. So the
  orchestrator decides conflicts.
- The orchestrator's model is a fast hosted model on the user's own subscription, in a warm session.

## Open questions for Braden

1. **Where hearing runs by default:** on the user's machine (no network, about 0.7 GB plus Kokoro,
   audio stays local) or on the tf-ai cluster (nothing installed, audio goes to our boxes, remote
   users through TruSphere)? And may continuous mic audio go through TruSphere at all?
2. **The early-packet speed trick:** on by default, or only after measuring?
3. **What is shared on merge:** short findings notes (recommended), the survivor reading the
   other's thread, or prepared screen state only?
4. **Queue fairness:** corrections first, then armed, then unarmed is the proposal. Slice length?
   Should a bubble that has waited long jump ahead?
5. **Cost limits on speculative bubbles:** a cap on live bubbles, on packets per minute, or none
   since subscriptions are flat?
6. **Default orchestrator provider:** Haiku where available is the suggestion. Order of preference
   when someone has several subscriptions, and does the user pick in Settings → Tandem?
7. **Brief replies:** always spoken through Kokoro and shown, or spoken only when the user spoke?
8. **Timed fade for replies** in addition to clearing on subject change?
9. **New safeguards, only if you want them:** a server block on outward GUI actions from an unarmed
   bubble, or a bubble confirming a contact name when the transcript is uncertain. Neither is in the
   design unless you ask.
10. **Fallback deadline:** how long to wait for actions before falling back to the thread path (the
    proposal is 1.5 s), and what "near its limit" means per provider.
11. **The decision engine as the first gate:** use it in front of the warm model once its real
    latency is in, or send every event to the warm model?
12. **The warm model's transport:** accept a hidden internal thread for its provider session in the
    first build, or build a thread-less provider session first?
13. **The live board after a restart:** acceptable to lose it (threads and ledger tasks survive), or
    persist a board snapshot?
