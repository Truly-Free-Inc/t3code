# Tandem: real-time voice

Tandem ([19_desktop-control.md](19_desktop-control.md)) hears the person with Apple's on-device
`SpeechTranscriber` and sends what they said to a thread. Today the pill waits until it thinks a
request is finished: 0.9 to 2.2 s after the last speech result by default, or 1.5 to 3 s of
microphone quiet plus a `finalize` with `desktopControlCarefulVoice`. The agent then starts
from nothing. It feels slow, and when the wait guesses wrong the agent acts on half a sentence
("Open the helpdesk chat and send a message" with no message).

This page makes Tandem feel live without a real-time speech model. The listener still only feeds
the thread: the agent starts on its best guess from the first stable words, later revisions of
the same utterance steer it, and anything that sends, deletes, buys or changes roles waits until
the utterance is complete. The pill says almost nothing.

The target feel is OpenAI's Skydive. From its demo videos (9 timed instances, ±0.3 s): median
1.47 s from the end of a spoken command to the first visible action, 0.6 to 1.5 s for clicks and
navigation, about 3 s for sends. It keeps listening while it works, types dictated text 0.2 to
1 s behind each phrase, speaks no replies, shows 2 to 4 word labels, and sends on an explicit
"send it" with no confirmation.

## Boundaries

- **Pill (Swift helper).** Owns listening, the stability of words and the end of an utterance.
  It emits utterance revisions; it does not decide what the request means.
- **Server (`desktopControl/`).** Turns each revision into a thread message or a steer, dedupes
  them, classifies each `desktop_act` line, and holds the risky ones until the utterance is
  final. It does not interpret the request either.
- **Agent (the thread's provider).** The only thing that decides what to do. It sees every
  revision as a message.
- **Not built:** a side model that decides on its own, a real-time speech model, spoken replies,
  confirmation dialogs.

## Flag and rollout

One server setting, `desktopControlRealtimeVoice` (boolean, default `false`), in Labs > Tandem on
web and `apps/mobile-nitro`. `apps/mobile` has no Tandem settings and gets none. Off, Tandem
behaves exactly as today, including `desktopControlCarefulVoice`. On, it replaces both
endpointing modes and the "…" convention. The server pushes it to the helper with the existing
`voice` op, so it applies the next time listening starts. The owner turns it on for their own use;
nobody else's default changes. Rollout after that trial is the owner's decision.

## Data model

An **utterance** is what the person says between two ends (see Endpointing). It has an id minted
by the pill (`u-<uuid>`) and revisions numbered from 1. Each revision carries the whole text so
far, never a delta.

Helper to server, one NDJSON event (replaces `prompt` when the flag is on):

```json
{
  "event": "utterance",
  "id": "u-…",
  "rev": 3,
  "text": "open the helpdesk chat and send",
  "final": false
}
```

Server state per pill session, in memory only:

- `utterances: Map<id, { lastRev, lastSentText, final, sentAt }>`
- `outwardDone: Set<string>` of `threadId|utteranceId|normalizedLine` for outward and
  irreversible lines that ran.

Nothing new is persisted. A server restart ends the pill session, as it does today.

## Pill: stability and endpointing

`fastResults` is on whenever the flag is on (first word in about 1 s instead of 4 s in one
third-party test). Volatile text is used, but only its stable part is sent before the end.

A word is **stable** when it is in finalized text, or when it has been unchanged across 2
volatile updates and 250 ms (400 ms for the last word). The pill sends a revision when:

1. **First draft:** at least 3 stable words and 300 ms since the last result. The agent starts
   here, usually before the person finishes.
2. **Growth:** the stable text gained a clause (a new `,`/`.`/`and`/`then` boundary or 4+ words)
   or an earlier stable word changed. At most one revision per 600 ms.
3. **Final:** at the end of the utterance, after `finalize`, with `final: true`.

The **end** is microphone quiet (level below 0.08) of:

| Last word or mark                                                                                | Quiet   |
| ------------------------------------------------------------------------------------------------ | ------- |
| Ends `.` `?` `!`, or a short imperative that is a known stop word ("stop", "send it", "done")    | 400 ms  |
| Anything else                                                                                    | 700 ms  |
| A trailing word (`and`, `to`, `the`, `but`, `so`, `with`, `um`, `uh`, …, as today's list) or `,` | 1500 ms |
| Hard cap since the last voice                                                                    | 3000 ms |

Return on the empty composer, the send button or mic-off end the utterance at once. Speech that
starts again within 1 s of an end opens a **new** utterance, not a revision of the old one; the
old one's actions already ran or are held, and the agent reads both. (Today's 4 s and 8 s
`revises` windows are what turned unrelated noise into restarts.)

## Server: delivering revisions

- **Rev 1** goes like a pill prompt today (`mode: "auto"`), with a shorter header: what the pill
  is, "start on your best guess; later messages with the same id refine it; reply `Done.` or a
  title of 2 to 5 words; never narrate", and the id: `[Tandem u-7f3a · still speaking]`.
- **Later revisions** of the same id are sent only when the text differs from the last one sent,
  as a steer with a one-line header and the whole text:
  `[Tandem u-7f3a rev 3 · replaces rev 2 · still speaking|finished]`. They never restart the
  turn: restarting throws away work the person wants kept. A revision that changed an earlier
  stable word also ends the running action batch (the existing `steer` stop signal).
- **A final whose text equals the last one sent** sends no message; it only marks the utterance
  final on the server, which releases held actions (below).
- **Dedupe:** `commandId`/`messageId` = `desktop-pill:<utteranceId>:<rev>`. A replayed event
  (helper restart, retry) maps to the same id and is dropped; an older `rev` than `lastRev` is
  dropped.
- **No "…" and no nudge** when the flag is on. If the agent can't act yet it starts only reads
  and looks and ends its turn silently; the next revision starts or steers it.

## Action safety classes

Every `desktop_act` line is classified on the server before it runs, from the line and, for
clicks, the accessibility label and role of the element under the point (helper hit-test):

| Class            | Examples                                                                                          | Runs on                |
| ---------------- | ------------------------------------------------------------------------------------------------- | ---------------------- |
| **read**         | observe, move, scroll, wait, hover                                                                | any revision           |
| **reversible**   | open an app or tab, click a link, menu or sidebar item, type into a field                         | any revision           |
| **outward**      | Return or ⌘Return in a message composer, click Send/Post/Reply/Submit/Share/Invite                | a final utterance only |
| **irreversible** | click Delete/Remove/Archive all/Buy/Purchase/Pay/Place order/Transfer, role or permission changes | a final utterance only |

Matching is on words in the label or the described target (`click "Send"`), case-insensitive.
A pixel click with no label is **reversible**; `key return` with focus in a text area whose
window title or role looks like a chat or mail composer is **outward**. Unknown stays
reversible: the gate exists for the failures we saw, not to second-guess every click.

**Gate.** When an outward or irreversible line comes in while the newest utterance in the
session is not final, `act` **holds** the batch, without returning, until:

- the utterance goes final and its text starts with the text the agent had when it called
  `act` (it only grew): the batch runs, then returns normally;
- a revision changes earlier words: the batch returns `held: superseded` unrun, and the agent
  reads the new message;
- 8 s pass: it returns `held: waiting for the rest of the request` unrun.

Holding instead of refusing saves a round trip on the common case: the agent types the message
while the person is still speaking and the send runs the instant they stop.

**Idempotency.** Outward and irreversible lines that ran are recorded in `outwardDone`. The same
normalized line for the same utterance returns `already done` instead of running again, so a
replayed revision, a retried tool call or a steer that repeats the request cannot send twice. A
new utterance can send again.

This changes [20_tandem-planner-actor.md](20_tandem-planner-actor.md)'s "one permissive mode"
only when the flag is on, and only by waiting: nothing asks for confirmation.

## Quiet pill

With the flag on the answer card shows only the turn's **last** assistant message, and only when
it is at most 12 words or the person asked a question (ends `?` or starts with a question word).
`Done.` shows as the status word, not a card. Preambles and narration never reach the card. No
speech is added. Status words stay as today.

## Read-only prefetch

On the first `heard` of an utterance the server takes a fresh frame of the display under the
pointer, so the agent's first `desktop_observe` returns a frame under 300 ms old instead of up
to 2 s. Nothing visible happens before the agent acts: focusing an app is not read-only.

## Known bugs fixed first (all users, no flag)

These are bugs, not behaviour changes, each fixed test-first:

1. **Lost steer between batches.** The helper's `act` clears the stop signal on entry, so a steer
   that lands between two batches never ends the next one. Clear it only after the steer is
   delivered to a batch.
2. **"…" nudge loop.** A "…" reply after a nudge starts another nudge, forever. One nudge per
   waiting episode.

Not in scope without the owner's decision: re-checking the screen before a pixel click (the
"menu already closed" failure). It is a new safeguard: see Open questions.

## Latency budget (flag on, typical command)

From the end of speech:

| Step                                                     | Budget                   |
| -------------------------------------------------------- | ------------------------ |
| Agent already started on the first draft                 | −1.0 s to 0 (before end) |
| STT tail after the last word (`fastResults`)             | 150–300 ms               |
| Final revision (700 ms quiet + finalize), only for sends | 700–900 ms               |
| Steer pickup by the agent (next tool boundary)           | 0–800 ms                 |
| Model to first `desktop_act` (when not already started)  | 800–1500 ms              |
| Observe + act on the helper                              | 150–400 ms               |

Targets: first visible action **p50 ≤ 1.5 s, p90 ≤ 2.5 s** after the end of speech for reads and
clicks (Skydive median 1.47 s); sends **p50 ≤ 2.5 s** after the end of speech.

## Metrics

The server logs one structured `tandem.voice` line per utterance (ids and timings only, no text):
speech start, first draft sent, last voice, final sent, first `desktop_act` executed, held count
and outcome, revisions sent, and pill words shown. A script in `scripts/` turns a log into:

- **Time to first action:** last voice to the first executed `desktop_act` line of that
  utterance (negative when the agent acted before the person finished).
- **Wrong early action rate:** share of utterances where a line ran on a non-final revision whose
  stable words later changed. Needs hand labelling for "wrong"; the proxy is the share of
  superseded holds and batches ended by a changed revision.
- **Pill words per turn:** words shown in the card or status, per utterance.
- **Cut-off sends:** outward lines that ran on text that later grew (should be 0 by construction).

## Failure and re-run

- Helper events are at least once; dedupe is by `utteranceId:rev`. A lost final (helper crash)
  leaves held batches to time out at 8 s with nothing sent.
- A thread that cannot be steered (provider without active steering, or a run still starting)
  queues the revision; the server collapses queued revisions of one utterance to the newest.
- Pill closed mid-utterance: nothing more is sent, held batches return unrun.
- Flag turned off mid-session: applies at the next listen; in-flight utterances finish under the
  old rules.

## How we know it is right

- **Unit tests:** the endpointer's stability and end rules on replayed volatile streams (the
  existing Swift replay harness), including the real failures: "open the helpdesk chat and send a
  message…" stays one utterance until the message text arrives; a trailing "and" waits 1.5 s;
  "send it" ends at 400 ms. The classifier on a table of lines and labels. The gate: hold then run
  on a grown final, superseded on a changed one, timeout, `already done` on a repeat. Revision
  dedupe and no-restart delivery. The two bug fixes.
- **Live, on the Mac with the real pill:** a scripted set of 20 spoken commands (Skydive-style
  streams, the failures above, two misheard-then-corrected requests) run with the flag off and
  on, measuring the metrics above. It is right when time to first action meets the targets, cut-off
  sends are 0, wrong early actions are at most 1 in 20, and the pill shows at most 5 words on
  average per command.

## Open questions for the owner

1. Re-check the target region before a pixel click when the frame is over 1 s old (fixes the
   "menu already closed" click). It is a new safeguard, so it is not built unless you want it.
2. Whether `apps/mobile` should get the toggle too (it has no Tandem settings today).
