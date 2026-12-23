# Tandem: real-time voice

Tandem ([19_desktop-control.md](19_desktop-control.md)) hears the person with Apple's on-device
`SpeechTranscriber` and sends what they said to a thread. Today the pill waits until it guesses
the request is finished and the agent then starts from nothing. By default it sends 0.9 to 2.2 s
after the last speech result, volatile text included, so it often fires mid-sentence. With
`desktopControlCarefulVoice` it counts loud audio or changed volatile text as activity, asks for
`finalize` after 1.2 s of quiet, sends finals once that same quiet reaches 1.5 to 3 s, sends
volatile text as is at 6 s, and restarts the turn with a `revises` copy when speech resumes. Either way it feels slow,
and a wrong guess gets acted on ("Open the helpdesk chat and send a message" with no message).

This page makes Tandem feel live without a real-time speech model. The listener still only feeds
the thread: the agent gets a first draft of what is being said and starts on its best guess, the
finished words follow as one more message, and anything that sends, deletes, buys or changes
roles only runs after the agent has the finished words. The pill says almost nothing.

The target feel is OpenAI's Skydive. From its demo videos (9 timed instances; speech end from
whisper, ±0.3 s; audio and video sync not verified across edits): median 1.47 s from the end of a
command to the first visible response, 0.6 to 1.5 s for clicks and navigation, about 3 s for
sends. It keeps listening while it works, types dictated text 0.2 to 1 s behind each phrase,
speaks no replies, shows 2 to 4 word labels, and sends on an explicit "send it" with no
confirmation. Those numbers mix captions, clicks and sends and come from edited videos, so our
targets below are per action kind and are checked against our own baseline, not against them.

## Boundaries

- **Pill (Swift helper).** Owns listening, which words are stable, when an utterance ends, and
  the last check before real input is posted (see Safety classes). It does not decide what a
  request means.
- **Server (`desktopControl/`).** Turns drafts and finals into thread messages, dedupes them,
  remembers which revision each thread has been given, and tells the helper whether a batch may
  post outward input. It does not interpret the request either.
- **Agent (the thread's provider).** The only thing that decides what to do.
- **Not built:** a side model that decides on its own, a real-time speech model, spoken replies,
  confirmation dialogs, extra screenshots ahead of time (the pill already keeps frames fresh
  while open; more prefetch waits for measurements).

## Flag and rollout

One server setting, `desktopControlRealtimeVoice` (boolean, default `false`), added to the
settings schema and patch schema, with a switch in Labs > Tandem on web (and so the desktop app)
`apps/mobile-nitro` and `apps/mobile`, so a remote Mac can be switched from a phone over any
connection mode (`apps/mobile` gets its first Tandem switch for this). Like careful voice, it is not among the preferences agents can change
(`t3_environment_preferences_update`). The server pushes it to the helper
with the `voice` op; it applies the next time listening starts.

Off, Tandem behaves exactly as today. On, it replaces both endpointing modes and the "…"
convention. The owner turns it on for their own trial; rollout after that is the owner's
decision.

## Data model

An **utterance** is what the person says between two committed ends. The pill mints its id
(`u-<uuid>`). It has at most three revisions, each carrying the whole text so far:

- `draft` revisions: the first one as soon as a stable prefix exists, and at most one more when
  the stable text gains a clause. Optional: a short command goes straight to final.
- one `final` revision, always, even when its text equals the last draft.

Helper to server (replaces `prompt` when the flag is on):

```json
{
  "event": "utterance",
  "id": "u-…",
  "rev": 2,
  "final": true,
  "text": "…",
  "voiceStart": 812.4,
  "voiceEnd": 815.1
}
```

`voiceStart`/`voiceEnd` are the helper's monotonic seconds, for metrics only. Server to helper:
`{"op":"ack","id":"u-…","rev":2,"outcome":"dispatched|duplicate|superseded|dropped"}`. Every
revision gets exactly one terminal ack, including drafts the server coalesced away or dropped.
Acks are events on the helper's output side, not replies on its one request lane, so they never
wait behind a running batch. The helper resends an unacknowledged revision, same id and rev,
after 2 s. This is at-least-once for as long as the helper process and its pipe live; there is no
reconnect to the same helper, so a helper or server restart loses the in-flight utterance and the
pill shows "Couldn't send", as today.

Server state, in memory, per pill session:

- `utterances: Map<id, { thread, lastRev, final, lastSentText }>`. An utterance is pinned to the
  thread its first revision went to; later revisions follow it there even if desktop ownership
  moves.
- `delivered: Map<thread, { utteranceId, rev, final }>`: the newest revision dispatched to each
  thread.

Nothing new is persisted.

## Pill: stability and the end of an utterance

`fastResults` and `volatileResults` are on when the flag is on. `fastResults` trades accuracy
for speed, which is why nothing outward runs on volatile text.

A word is **stable** when it is in finalized text, or when the volatile text up to and including
it has not changed for 300 ms of wall time (500 ms for the last word), measured per audio range,
not per result count, so sparse updates do not starve it and frequent updates do not reset it.
The **first draft** goes when the stable prefix has 2 words and the person is still speaking or
has paused under the end threshold. A second draft goes only if the stable text gains a clause
(4 or more words, or a `,`/`and`/`then` boundary) and at least 1 s has passed since the first.

The **end** is measured on the same "speaking" signal careful mode uses today (level meter
at 0.08 or new volatile text), and unfinished words win over punctuation, because the
transcriber puts a period at mid-request pauses:

| Last word                                                          | Quiet before ending |
| ------------------------------------------------------------------ | ------------------- |
| A trailing word (today's list: `and`, `to`, `the`, `um`, …) or `,` | 1500 ms             |
| Ends `.` `?` `!`                                                   | 600 ms              |
| Anything else                                                      | 800 ms              |
| Cap since the last voice                                           | 3000 ms             |

Reaching the end is provisional. The helper then calls `finalize(through:)` with the timestamp
of the last audio it fed the analyzer and waits for results through that time. Only then is the
`final` revision sent. If speech resumes before that, the utterance simply continues. If
finalize fails or the cap is hit with volatile text left, the last draft stands and no final is
sent, so nothing outward can run on it; the next utterance starts fresh. Return on the empty
composer, the send button or mic-off end the utterance at once and also finalize through the
last audio before sending, instead of cancelling the results task first.

Speech after a committed final starts a new utterance. Today's 4 s and 8 s `revises` windows,
which turned unrelated noise into turn restarts, are not used.

## Server: delivering drafts and finals

- **Header.** The first revision actually delivered to the thread (which may be the final, when
  drafts were coalesced or dropped) carries a short header: what the pill is;
  "this is live speech, a draft until a message with the same id says finished"; "start reads,
  looks and reversible steps on your best guess"; "send, delete, buy or change roles only after
  the finished message"; "reply `Done.` or a title of at most 5 words; never narrate". Later
  revisions carry one line: `[Tandem u-7f3a · draft 2]` or `[Tandem u-7f3a · finished]`, then the
  whole text. A final whose text equals the last draft is still delivered, as the one line and
  the text, so an agent that ended its turn waiting always gets started again. The finished line
  restates the one rule it unlocks ("finished: you may now send, delete or buy what it asks").
- **Typed requests are finished.** Text typed and sent from the pill composer still goes as a
  `prompt` and counts as a final for its run. The draft gate applies only to runs started or
  steered by a voice draft; other desktop callers are not affected.
- **No restart, one pending revision.** Revisions go with a new delivery mode, `steer-or-queue`:
  steer the active run if its provider supports steering, otherwise queue behind it; never
  interrupt or restart. The server keeps at most one undelivered revision per utterance: a newer
  one replaces a queued older one before dispatch. Providers without steering get the final as a
  queued next turn and drafts are dropped for them, which is today's behaviour minus the
  restart.
- **Dedupe.** `commandId` and `messageId` are `desktop-pill:<utteranceId>:<rev>`. Orchestration
  already reserves command ids, so a resent revision is a no-op; a `rev` at or below `lastRev` is
  dropped before dispatch.
- **No "…" and no nudge** when the flag is on. An agent that can't act yet does only reads and
  ends its turn; the final always arrives and starts it.

## Action safety classes

> **Pending the owner's decision.** Two independent reviews found that a complete automatic
> guarantee for raw GUI input is not reachable: unlabeled clicks, drags, Space on a focused
> button and non-Return shortcuts can also send, a steer cannot be proven read by the model,
> and a speaker who pauses past finalization mid-request gets a final that is really a half
> sentence. The rule below is therefore best effort unless the owner picks a user-committed
> end for outward actions. See Open questions.

The guarantee: **outward and irreversible input is only posted for a thread whose newest
delivered revision is final**, and no newer revision for that thread is waiting to be delivered.
Classification happens in the helper at the moment each input is about to be posted, after
description clicks and `desktop_step` targets have been resolved, so both tools and every line
type pass through the same check against the screen and focus that the input will actually hit.

| Class            | Input as posted                                                                                                                                                            | Before final |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **read**         | observe, move, scroll, wait                                                                                                                                                | runs         |
| **reversible**   | open an app or URL, click, typing without a newline, shortcuts without Return                                                                                              | runs         |
| **outward**      | Return or Enter with any modifiers, typed text containing `\n` or `\r`; a click whose accessibility title or description contains Send, Post, Reply, Submit, Share, Invite | held         |
| **irreversible** | a click whose accessibility title or description contains Delete, Remove, Buy, Purchase, Pay, Place order, Transfer, Make admin, Change role                               | held         |

The helper reads the accessibility element under the point with one
`AXUIElementCopyElementAtPosition` call per click, right before posting it. A click with no
accessibility label, or a drag, is **reversible**: catching unlabeled Send buttons by pixels
would need a model on the input path. That gap is listed under Open questions.

Each `act` batch carries `admit: "final" | "draft"`, computed by the server from `delivered` for
the calling thread when the batch starts and checked again just before the helper posts the
first outward line. With `draft`, the helper runs lines in order up to the first held one and
stops there, returning `waiting_for_final` and how many lines ran. The tool result tells the
agent: "Stopped before <line>: the person is still speaking. Do it again after the finished
message." Nothing blocks inside the tool call: Claude reads a steer only at a tool boundary and
Codex's steer acknowledgement does not mean the model has read it, so a blocked call could be
released by a correction the model has not seen.

`desktop_step` passes its step `target` text to the helper as the label for classification when
the actor reduced it to a point, and reports `waiting_for_final` as its own step result, not as
done.

Tandem-origin forwarding through `t3_thread_send` (the run sends another thread a message as the
user) follows the same rule: allowed only when the forwarding run's newest delivered pill
revision is final.

**Idempotency, honestly.** Thread messages from the pill are idempotent by command id. Raw GUI
input cannot be: two identical `key return` lines may be two intended messages. So each `act`
call gets an operation id from its tool call id, reserved atomically before posting; a retry of
the same tool call returns the first result instead of posting again. If the helper posted
outward input and its reply is lost, the result is `uncertain: look before retrying`, never a
silent retry.

This changes [20_tandem-planner-actor.md](20_tandem-planner-actor.md)'s "one permissive mode"
only when the flag is on, and only by order: outward input waits for the finished words.

## Quiet pill

With the flag on the answer card shows only the completed last assistant message of the run that
handled the utterance's final (runs that only saw drafts show no card), cut to 8 words with an ellipsis; the full text stays in the thread.
`Done.` shows as the status word, not a card. Preambles, narration and streaming text never
reach the card. On-screen answers (`tandemAnswerOnScreen`) are unchanged: the agent draws them
itself. No speech is added. The status line shows a fixed "Listening" instead of the live words.

## Timing log

Flag-independent, so the flag-off baseline can be measured first. The helper stamps, in
monotonic seconds: voice start and end per request, each prompt or revision sent, each frame's
capture time (not receipt time), and each input posted. The server writes one `tandem.voice`
line per request to the server log, ids and timings only, never text, joined with provider
delivery and first-action times. `scripts/tandem-voice-metrics.ts` turns a log into the metrics
below.

## Latency budget (flag on)

From the end of speech:

| Step                                                  | Budget                   |
| ----------------------------------------------------- | ------------------------ |
| Agent already working from the first draft            | −1.5 to 0 s (before end) |
| End threshold, then `finalize` (sends only)           | 0.8–1.3 s                |
| Steer pickup at the next tool boundary                | 0–0.8 s                  |
| Model to the next `desktop_act` (not already started) | 0.8–1.5 s                |
| Helper posts input                                    | 0.05–0.2 s               |

Targets, against the flag-off baseline on the same scripted commands:

- **Clicks and navigation:** first posted input p50 ≤ 1.5 s, p90 ≤ 2.5 s after the end of speech.
- **Sends:** posted p50 ≤ 3 s after the end of speech.
- **Captions:** no target; the quiet pill shows almost none.

## Metrics

- **Time to first action:** spoken end (hand-labelled from the recording) to the first posted
  input for that request, per action kind. Negative when the agent acted early.
- **Wrong early action rate:** share of requests where input posted before the final was wrong
  for the finished words, hand-labelled on the scripted set.
- **Cut-off sends:** outward input posted for a request the person had not finished, judged
  against the hand-labelled spoken end, so a false end whose continuation became a new utterance
  counts. Target 0.
- **Pill words per request:** words shown in the card or status.

## Failure and re-run

- Revisions are resent until acknowledged and deduped by `utteranceId:rev`; the server advances
  `lastRev` only after dispatch succeeds.
- Stop, pill close, helper exit or a new owner thread clear `delivered` for the affected thread,
  so any later outward line is held.
- A lost final leaves the agent with a draft and every outward line held; the person says it
  again or presses Return.
- Flag turned off mid-session: applies at the next listen.

## Bugs fixed on their own

Separate PRs, each with a failing test first, behaviour for all users:

1. **Lost steer between batches.** The launcher only raises the stop signal while the helper is
   busy, and `act` clears it on entry, so a request that lands between two batches never ends
   the next one. Fix with a request generation number: a batch started for an older generation
   stops as soon as it starts.
2. **"…" nudge loop.** A "…" reply after a nudge, or a turn that ends with tools and no text,
   leaves the thread waiting and starts another nudge. One nudge per waiting episode, and the
   waiting state clears when the run ends without text.

## How we know it is right

- **Unit tests:** the endpointer on replayed volatile streams with recorded levels and real result
  timing (the replay harness today uses on/off levels and forces finals in 200 ms; it gets
  recorded fixtures), including the real failures: "open the helpdesk chat and send a message…"
  holds its send until the message text is final; a trailing "and" outranks a period; "send it"
  ends after 600 ms. The helper's classifier on a table of posted inputs and accessibility
  labels. The gate: `admit: draft` stops before the first outward line; Stop and supersession
  clear admission; a repeated tool call does not repost. Delivery: dedupe, one pending revision,
  no restart, final always delivered. The two bug fixes.
- **Evals** (`evals/`, per its README): the new header, `waiting_for_final` and `uncertain`
  results. Cases: the agent starts reads on a draft, does not send before the finished message,
  sends right after it, does not narrate, and stops before acting when a final contradicts the
  draft.
- **Live, on the Mac with the real pill:** 20 scripted spoken commands (Skydive-style streams,
  the failures above, two misheard-then-corrected requests), recorded, flag off then on. It is
  right when the targets hold against the baseline, cut-off sends are 0, wrong early actions are
  at most 1 in 20, and the pill shows at most 3 words per request on average.

## Open questions for the owner

1. Re-check the target before a pixel click when the frame is over 1 s old (the "menu already
   closed" click). It is a new safeguard, so it is not built unless you want it.
2. Unlabeled clicks and drags run before the final. Catching an unlabeled Send button needs a
   model on the input path; leave the gap, or hold every click in a composer window until final?
3. Ends are automatic. If wrong early actions stay above 1 in 20, should outward input instead
   wait for an explicit end (Return or "send it")?
4. Raw GUI input cannot be made idempotent end to end: a lost reply after a posted send is
   reported as `uncertain` and the agent must look before retrying. Accept that limit?
