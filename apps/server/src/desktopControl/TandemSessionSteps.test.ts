import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as TandemApprovals from "./TandemApprovals.ts";
import * as TandemBubbles from "./TandemBubbles.ts";
import type { Answer } from "./TandemDecisionSource.ts";
import * as TandemSession from "./TandemSession.ts";
import { makeSession, said, started, THREAD } from "./TandemSession.testkit.ts";

const SEND_SAM = { action: "send", what: "Running late", to: "Sam" } as const;
const mayStep = (approvals: TandemApprovals.TandemApprovals["Service"]) =>
  approvals.check({ threadId: THREAD, action: "send", tool: "t3_messaging_send", input: {} });

it.effect("lets a bubble send on a clear instruction, and asks the model about any other", () =>
  Effect.gen(function* () {
    const { session, decide, reads, sent, approvals } = yield* makeSession("conflict");
    const bubbleId = yield* started(session, decide);
    yield* Queue.takeAll(reads);
    assert.strictEqual(yield* mayStep(approvals), "refused");
    assert.lengthOf(yield* Queue.takeAll(reads), 1);

    yield* session.hear(said("send it to Sam", true));
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, ...SEND_SAM },
        { kind: "approved", bubbleId, via: "instruction" },
      ],
    });
    assert.include(
      (yield* Queue.take(sent)).text,
      "[Approved by the user] send (Sam): Running late",
    );
    assert.strictEqual(yield* mayStep(approvals), "approved");

    // What was approved was part of the work a correction replaces.
    yield* decide({ actions: [{ kind: "steer", bubbleId, text: "Ask Kim instead" }] });
    assert.strictEqual(yield* mayStep(approvals), "refused");
    assert.isUndefined((yield* session.board).bubbles[0]?.approval);
  }).pipe(Effect.scoped),
);

/** A bubble that asks whether to text Sam, and an utterance that answers it. */
const asking = Effect.gen(function* () {
  const made = yield* makeSession();
  const { session, decide, sent, approvals, reads } = made;
  const bubbleId = yield* started(session, decide);
  yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
  yield* Queue.takeAll(reads);
  const say = (text: string, final = false, id = "u2") =>
    session.hear({ ...said(text, final), id });
  const yes = decide({
    actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }],
  });
  const keep = decide({ actions: [{ kind: "keep" }] });
  /** What became of the step, once nothing is left to do. */
  const step = Effect.gen(function* () {
    yield* TestClock.adjust("1 milli");
    const told = yield* Queue.size(sent);
    const { approval } = (yield* session.board).bubbles[0]!;
    const check = yield* mayStep(approvals);
    if (approval === undefined) return "gone";
    const isSent = approval.approved !== undefined && told === 1 && check === "approved";
    return isSent ? "sent" : approval.approved === undefined && told === 0 ? "asked" : "broken";
  });
  const asks = Effect.map(Queue.clear(reads), (all) => all.length);
  return { ...made, bubbleId, say, yes, keep, step, asks };
});

it.effect("a yes at the start of a sentence for someone else sends nothing", () =>
  Effect.gen(function* () {
    const { say, yes, keep, step } = yield* asking;
    yield* say("yes");
    yield* yes;
    for (const _ of [1, 2, 3]) yield* say("yes");
    assert.strictEqual(yield* step, "asked");
    yield* say("yes honey dinner");
    yield* keep;
    yield* say("yes honey dinner at six is fine", true);
    assert.strictEqual(yield* step, "asked");
    yield* keep;
    assert.strictEqual(yield* step, "asked");
    // The question is still theirs to answer.
    yield* say("yes", true, "u3");
    yield* yes;
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect("a yes that the model calls an instruction waits for the end of its sentence too", () =>
  Effect.gen(function* () {
    const { decide, bubbleId, say, keep, step } = yield* asking;
    const yes = decide({
      actions: [{ kind: "approved", bubbleId, via: "instruction", words: "yes" }],
    });
    yield* say("yes");
    yield* yes;
    for (const _ of [1, 2, 3]) yield* say("yes");
    assert.strictEqual(yield* step, "asked");
    yield* say("yes honey");
    yield* keep;
    for (const _ of [1, 2, 3]) yield* say("yes honey dinner");
    assert.strictEqual(yield* step, "asked");
    yield* say("yes honey dinner at six is fine", true);
    yield* keep;
    assert.strictEqual(yield* step, "asked");

    yield* say("yes", false, "u3");
    yield* yes;
    assert.strictEqual(yield* step, "asked");
    yield* say("yes", true, "u3");
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect.each(["corrects the bubble", "rewords the step"] as const)(
  "a yes called an instruction waits for its end too when the same answer %s",
  (how) =>
    Effect.gen(function* () {
      const { session, decide, bubbleId, say, sent } = yield* asking;
      const step =
        how === "corrects the bubble"
          ? SEND_SAM
          : ({ action: "send", what: "I am late", to: "Sam Smith" } as const);
      const answer = decide({
        actions: [
          ...(how === "corrects the bubble"
            ? [{ kind: "steer", bubbleId, text: "Text Sam" } as const]
            : []),
          { kind: "approve", bubbleId, ...step },
          { kind: "approved", bubbleId, via: "instruction", words: "yes" },
        ],
      });
      const approvedTexts = Effect.map(Queue.clear(sent), (all) =>
        all.map(({ text }) => text).filter((text) => text.includes("[Approved by the user]")),
      );
      yield* say("yes");
      yield* answer;
      for (const _ of [1, 2, 3]) yield* say("yes");
      yield* TestClock.adjust("1 milli");
      assert.deepStrictEqual(yield* approvedTexts, []);
      yield* say("yes", true);
      yield* TestClock.adjust("1 milli");
      assert.lengthOf(yield* approvedTexts, 1);
      assert.lengthOf((yield* session.board).bubbles, 1);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["spoken-yes", "instruction"],
  ["instruction", "spoken-yes"],
  ["instruction", "instruction"],
] as const)("a yes used as %s approves no second step as %s", ([first, second]) =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, step, sent } = yield* asking;
    const yes = (via: "spoken-yes" | "instruction") =>
      decide({ actions: [{ kind: "approved", bubbleId, via, words: "yes" }] });
    yield* say("yes", true);
    yield* yes(first);
    assert.strictEqual(yield* step, "sent");
    yield* Queue.clear(sent);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM, to: "Kim" }] });
    yield* yes(second);
    yield* TestClock.adjust("1 milli");
    assert.isUndefined((yield* session.board).bubbles[0]?.approval?.approved);
    assert.strictEqual(yield* Queue.size(sent), 0);
    yield* say("yes", true, "u3");
    yield* yes(second);
    assert.include((yield* Queue.take(sent)).text, "send (Kim)");
  }).pipe(Effect.scoped),
);

it.effect("a yes that was used approves no second step when the next yes was misheard", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, yes, step, sent } = yield* asking;
    yield* say("yes", true);
    yield* yes;
    assert.strictEqual(yield* step, "sent");
    yield* Queue.clear(sent);
    const forKim = { ...SEND_SAM, to: "Kim" };
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...forKim }] });
    yield* say("yeah", false, "u3");
    yield* decide({
      actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yeah" }],
    });
    yield* say("yard work is done", true, "u3");
    yield* yes;
    yield* TestClock.adjust("1 milli");
    const { approval } = (yield* session.board).bubbles[0]!;
    assert.deepInclude(approval, forKim);
    assert.isUndefined(approval?.approved);
    assert.strictEqual(yield* Queue.size(sent), 0);

    yield* say("yes", true, "u4");
    yield* yes;
    assert.include((yield* Queue.take(sent)).text, "send (Kim)");
  }).pipe(Effect.scoped),
);

it.effect("a yes counts as its sentence ends, without another question if all of it was read", () =>
  Effect.gen(function* () {
    const { say, yes, step, asks } = yield* asking;
    yield* say("yes");
    yield* yes;
    assert.strictEqual(yield* step, "asked");
    yield* say("yes", true);
    assert.strictEqual(yield* step, "sent");
    yield* yes;
    yield* asks;
    yield* say("what's the weather", true, "u3");
    yield* yes;
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect("a yes with more after it counts once the model has read all of it", () =>
  Effect.gen(function* () {
    const { say, yes, step, asks } = yield* asking;
    yield* say("yes");
    yield* yes;
    yield* say("yes send it");
    yield* yes;
    assert.strictEqual(yield* step, "asked");
    yield* asks;
    // "um" is worth no question of its own.
    yield* say("yes send it um", true);
    assert.strictEqual(yield* asks, 1);
    assert.strictEqual(yield* step, "asked");
    yield* yes;
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect("a yes that is taken back in the same sentence sends nothing", () =>
  Effect.gen(function* () {
    const { say, yes, keep, step } = yield* asking;
    yield* say("yes");
    yield* yes;
    yield* say("yes actually no", true);
    assert.strictEqual(yield* step, "asked");
    yield* keep;
    assert.strictEqual(yield* step, "asked");
  }).pipe(Effect.scoped),
);

it.effect("a step dropped at No stays dropped when the whole sentence is judged a yes", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, yes, sent, approvals } = yield* asking;
    yield* say("no");
    yield* decide({ actions: [{ kind: "pop", bubbleId }] });
    yield* Queue.clear(sent);
    yield* say("no don't send it", true);
    yield* yes;
    yield* TestClock.adjust("10 seconds");
    assert.strictEqual(yield* Queue.size(sent), 0);
    assert.notStrictEqual(yield* mayStep(approvals), "approved");
    assert.lengthOf((yield* session.board).bubbles, 0);
  }).pipe(Effect.scoped),
);

it.effect.each(["never", "unreadable", "asleep", "stopped", "declined", "typed"] as const)(
  "a yes in a sentence that goes on: %s",
  (then) =>
    Effect.gen(function* () {
      const { session, approvals, say, yes, step, events, asks } = yield* asking;
      yield* say("yes");
      yield* yes;
      for (const _ of [1, 2, 3]) yield* say("yes");
      if (then === "never") yield* say("what's the weather", true, "u3");
      if (then === "asleep") yield* session.listens("sleeping");
      if (then === "stopped") yield* session.stop;
      const { approval } = (yield* session.board).bubbles[0]!;
      if (then === "declined") yield* approvals.declined(approval!.id);
      if (then === "unreadable") {
        yield* say("yes honey", true);
        yield* Queue.offer(events, { kind: "undecided" });
      }
      if (then === "typed") {
        yield* session.hear({ id: "typed:1", text: "yes", final: true, typed: true });
        yield* yes;
      }
      yield* asks;
      const gone = then === "stopped" || then === "declined";
      assert.strictEqual(yield* step, gone ? "gone" : then === "typed" ? "sent" : "asked");
      if (then === "typed") return;
      yield* say("yes", true);
      assert.strictEqual(yield* step, gone ? "gone" : "asked");
      if (then !== "unreadable") return;
      // Their words approved nothing yet, so they still can.
      yield* yes;
      assert.strictEqual(yield* step, "sent");
    }).pipe(Effect.scoped),
);

it.effect.each(["news was answered", "news had an unreadable answer", "the yes was read"] as const)(
  "a yes is asked about again when its sentence ends after %s",
  (when) =>
    Effect.gen(function* () {
      const { session, say, yes, keep, step, asks, events } = yield* asking;
      yield* say("yes");
      for (const _ of [1, 2, 3]) yield* say("yes");
      if (when !== "the yes was read") {
        yield* yes;
        yield* session.reported(THREAD, "The text to Sam is ready.");
        if (when === "news was answered") yield* keep;
        else yield* Queue.offer(events, { kind: "undecided" });
        yield* TestClock.adjust("1 milli");
        yield* asks;
        yield* say("yes", true);
      } else {
        yield* session.reported(THREAD, "The text to Sam is ready.");
        yield* asks;
        // "um" is worth no question, and the answer about "yes" is still on its way.
        yield* say("yes um", true);
        assert.strictEqual(yield* asks, 0);
        yield* yes;
      }
      assert.strictEqual(yield* asks, 1);
      assert.strictEqual(yield* step, "asked");
      yield* asks;
      yield* yes;
      assert.strictEqual(yield* asks, 0);
      assert.strictEqual(yield* step, "sent");
    }).pipe(Effect.scoped),
);

it.effect("counts a yes once its words can no longer change, and never one that was misheard", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
    const answer = (text: string, final = false) =>
      session.hear({ ...said(text, final), id: "u2" });
    const yes = decide({
      actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }],
    });
    yield* answer("yes");
    yield* yes;
    assert.strictEqual(yield* mayStep(approvals), "refused");
    yield* answer("yesterday");
    yield* answer("yesterday", true);
    assert.strictEqual(yield* mayStep(approvals), "refused");

    yield* answer("yesterday no wait yes");
    yield* yes;
    yield* answer("yesterday no wait yes and check Stripe", true);
    yield* yes;
    assert.include((yield* Queue.take(sent)).text, "[Approved by the user]");
    assert.strictEqual(yield* mayStep(approvals), "approved");
  }).pipe(Effect.scoped),
);

it.effect(
  "sends the version that was on screen as they said yes, and tells what changed since",
  () =>
    Effect.gen(function* () {
      const { session, decide, sent, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      const ask = (what: string) =>
        decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM, what }] });
      yield* ask("Running late");
      const { id } = (yield* session.board).bubbles[0]!.approval!;
      yield* approvals.shown(id, 1);
      yield* TestClock.adjust("2 seconds");
      yield* ask("Running late, sorry");
      yield* approvals.shown(id, 2);
      yield* TestClock.adjust("300 millis");
      // Speech recognition is late: their voice ended before the second version appeared.
      yield* session.hear({ ...said("yes", true), id: "u2", quietMs: 500 });
      yield* decide({
        actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }],
      });
      const { text } = yield* Queue.take(sent);
      assert.match(text, /^\[Approved by the user\] send \(Sam\): Running late\n/);
      assert.include(text, "changed since to: send (Sam): Running late, sorry");
    }).pipe(Effect.scoped),
);

const clearly = (bubbleId: string, what: string = SEND_SAM.what, words?: string): Answer => ({
  actions: [
    { kind: "approve", bubbleId, ...SEND_SAM, what },
    { kind: "approved", bubbleId, via: "instruction", ...(words && { words }) },
  ],
});
/** What a late approval would have reached the bubble with, once the board has nothing left to do. */
const lateNews = Effect.fnUntraced(function* (
  decide: (answer: Answer) => Effect.Effect<void>,
  sent: Queue.Dequeue<{ readonly text: string }>,
) {
  yield* decide({ actions: [] });
  return (yield* Queue.size(sent)) === 0
    ? []
    : (yield* Queue.takeAll(sent)).map(({ text }) => text);
});

it.effect("a correction reaches the bubble with the approvals given along with it", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals, queue } = yield* makeSession("conflict");
    const bubbleId = yield* started(session, decide);
    yield* session.hear({ ...said("no wait send it to Sam and Kim", true), id: "u2" });
    yield* decide({
      actions: [
        { kind: "steer", bubbleId, text: "Send it to Sam and Kim" },
        ...clearly(bubbleId).actions,
        { kind: "approve", bubbleId, ...SEND_SAM, to: "Kim" },
        { kind: "approved", bubbleId, via: "instruction" },
      ],
    });
    // On its own, an approval waits behind the turn that the correction starts.
    const { text, restart } = yield* Queue.take(sent);
    assert.isTrue(restart);
    assert.match(
      text,
      /^\[Correction.*Sam and Kim\n\n\[Approved.*send \(Sam\).*\n\n\[Approved.*send \(Kim\)/,
    );
    assert.deepStrictEqual(yield* lateNews(decide, sent), []);
    assert.strictEqual(yield* mayStep(approvals), "approved");
    /** What the bubble waits for the screen as, on its next turn. */
    const waitsAs = Effect.gen(function* () {
      const other = yield* queue.acquire(ThreadId.make("thread:other"));
      const turn = yield* queue.acquire(THREAD).pipe(Effect.forkChild({ startImmediately: true }));
      const view = yield* queue.views.pipe(
        Stream.filter(({ waiting }) => waiting.length === 1),
        Stream.runHead,
      );
      yield* queue.release(other!);
      yield* queue.release((yield* Fiber.join(turn))!);
      return Option.getOrThrow(view).waiting[0]!.kind;
    });
    assert.deepStrictEqual([yield* waitsAs, yield* waitsAs], ["correction", "approved"]);
  }).pipe(Effect.scoped),
);

it.effect("a yes approves the step it was for, not another one asked before it was applied", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
    yield* approvals.shown((yield* session.board).bubbles[0]!.approval!.id, 1);
    yield* session.hear({ ...said("yes", true), id: "u2" });
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, action: "delete", what: "Project X", to: "The Hub" },
        { kind: "approved", bubbleId, via: "spoken-yes", words: "yes" },
      ],
    });
    assert.include((yield* Queue.take(sent)).text, "send (Sam): Running late");
    assert.strictEqual(yield* mayStep(approvals), "approved");
    assert.strictEqual(
      yield* approvals.check({
        threadId: THREAD,
        action: "delete",
        tool: "t3_project_delete",
        input: {},
      }),
      "refused",
    );
    assert.strictEqual((yield* session.board).bubbles[0]?.approval?.what, "Project X");
  }).pipe(Effect.scoped),
);

const BOTH = { action: "send", what: "a message that it is ready", to: "Sam and Kim" } as const;
/** A bubble asked about Sam and Kim; what an answer with these words and steps tells it. */
const answersBoth = Effect.fnUntraced(function* (
  words: string,
  steps: ReadonlyArray<{ readonly what: string; readonly to: string }>,
  order: "step first" | "yes first" | "yes in an earlier answer" = "step first",
) {
  const { session, decide, sent, approvals } = yield* makeSession();
  const bubbleId = yield* started(session, decide);
  yield* decide({ actions: [{ kind: "approve", bubbleId, ...BOTH }] });
  yield* approvals.shown((yield* session.board).bubbles[0]!.approval!.id, 1);
  const yes = { kind: "approved", bubbleId, via: "spoken-yes", words } as const;
  const asked = steps.map((step) => ({
    kind: "approve" as const,
    bubbleId,
    action: "send" as const,
    ...step,
  }));
  if (order === "yes in an earlier answer") {
    yield* session.hear({ ...said("Yes, send", false), id: "u2" });
    yield* decide({ actions: [{ ...yes, words: "Yes" }] });
  }
  yield* session.hear({ ...said(words, true), id: "u2" });
  yield* decide({ actions: order === "step first" ? [...asked, yes] : [yes, ...asked] });
  yield* TestClock.adjust("1 milli");
  const told = (yield* Queue.clear(sent)).map(({ text }) => text);
  const { approval } = (yield* session.board).bubbles[0]!;
  return { told: told.join("\n\n"), isAsked: approval?.approved === undefined };
});

it.effect.each([
  ["Sam", "step first"],
  ["Sam", "yes first"],
  ["Sam", "yes in an earlier answer"],
  ["Kim", "step first"],
] as const)("a yes to only %s approves nothing for the other, %s", ([to, order]) =>
  Effect.gen(function* () {
    const words = `Yes, send the one to ${to}.`;
    const what = "the message that it is ready";
    const { told, isAsked } = yield* answersBoth(words, [{ what, to }], order);
    const approved = told.split("\n").filter((line) => line.startsWith("[Approved by the user]"));
    assert.deepEqual(approved, [`[Approved by the user] send (${to}): ${BOTH.what}`]);
    assert.include(told, `answered: "${words}"`);
    // Nothing is left to ask, so it isn't sent twice.
    assert.isFalse(isAsked);
  }).pipe(Effect.scoped),
);

it.effect("a yes to both, given as a step for each, approves both and asks nothing more", () =>
  Effect.gen(function* () {
    const what = "the message that it is ready";
    const { told, isAsked } = yield* answersBoth("Yes, send both.", [
      { what, to: "Sam" },
      { what, to: "Kim" },
    ]);
    assert.include(told, `[Approved by the user] send (Sam, Kim): ${BOTH.what}`);
    assert.include(told, 'answered: "Yes, send both."');
    assert.isFalse(isAsked);
  }).pipe(Effect.scoped),
);

it.effect(
  "a yes with another text for the same people says what they answered and the change",
  () =>
    Effect.gen(function* () {
      const words = "Yes, but say tomorrow.";
      const { told, isAsked } = yield* answersBoth(words, [
        { what: "Ready tomorrow", to: BOTH.to },
      ]);
      assert.include(told, `answered: "${words}". It has changed since to: send (Sam and Kim)`);
      assert.isFalse(isAsked);
    }).pipe(Effect.scoped),
);

it.effect("a yes with a step for somebody else approves nothing, and the question stays", () =>
  Effect.gen(function* () {
    const { told, isAsked } = yield* answersBoth("Yes, send it to Alex.", [
      { what: "the message that it is ready", to: "Alex" },
    ]);
    assert.strictEqual(told, "");
    assert.isTrue(isAsked);
  }).pipe(Effect.scoped),
);

it.effect("a yes whose sentence names only some of the people leaves the question open", () =>
  Effect.gen(function* () {
    const { told, isAsked } = yield* answersBoth("Yes, send the one to Sam.", []);
    assert.strictEqual(told, "");
    assert.isTrue(isAsked);
  }).pipe(Effect.scoped),
);

/** What an answer does when these questions were open, the first of them shown. */
const answersOpen = Effect.fnUntraced(function* (
  open: ReadonlyArray<Step>,
  words: string,
  steps: ReadonlyArray<Step>,
  later: ReadonlyArray<Step> = [],
) {
  const { session, decide, sent, approvals } = yield* makeSession();
  const bubbleId = yield* started(session, decide);
  const asks = (all: ReadonlyArray<Step>) =>
    all.map((step) => ({ kind: "approve" as const, bubbleId, ...step }));
  yield* decide({ actions: asks(open) });
  yield* approvals.shown((yield* session.board).bubbles[0]!.approval!.id, 1);
  yield* session.hear({ ...said(words, true), id: "u2" });
  const yes = { kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" } as const;
  yield* decide({ actions: [...asks(steps), yes] });
  if (later.length > 0) yield* decide({ actions: [...asks(later), yes] });
  yield* TestClock.adjust("1 milli");
  const told = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n\n");
  const left: Array<string> = [];
  for (;;) {
    const { approval } = (yield* session.board).bubbles[0]!;
    if (approval === undefined || approval.approved !== undefined) break;
    left.push(`${approval.what} > ${approval.to}`);
    yield* approvals.declined(approval.id);
  }
  return { told, left };
});
type Step = { readonly action: "send" | "delete"; readonly what: string; readonly to: string };
const INVOICE = { action: "send", what: "the invoice", to: "Sam" } as const;
const CONTRACT = { action: "send", what: "the contract", to: "Sam" } as const;
const OLD_DEMO = { action: "delete", what: "Old demo", to: "The Hub" } as const;
const BUDGET = { action: "delete", what: "Budget 2026", to: "The Hub" } as const;
const NEW_INVOICE = { ...INVOICE, what: "the invoice for Sam" };
const NEW_CONTRACT = { ...CONTRACT, what: "the contract for Sam" };

it.effect.each([
  ["repeated", [INVOICE, CONTRACT], "Yes, the invoice.", [INVOICE, CONTRACT], "the contract > Sam"],
  ["deletes", [OLD_DEMO, BUDGET], "Yes, Old demo.", [OLD_DEMO, BUDGET], "Budget 2026 > The Hub"],
  [
    "reworded",
    [INVOICE, CONTRACT],
    "Yes, the invoice.",
    [NEW_CONTRACT, NEW_INVOICE],
    "the contract > Sam",
  ],
] as const)(
  "a yes to one of two questions for the same person leaves the other open: %s",
  ([, open, words, steps, other]) =>
    Effect.gen(function* () {
      const { told, left } = yield* answersOpen(open, words, steps);
      assert.include(told, `(${open[0].to}): ${open[0].what}`);
      assert.notInclude(told, open[1].what);
      assert.deepEqual(left, [other]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["for somebody else", [INVOICE, { ...CONTRACT, to: "Kim" }], "Yes, send the one to Kim."],
  ["for the same person", [INVOICE, CONTRACT], "Yes, the contract."],
] as const)(
  "a yes that repeats only the question behind the one shown approves neither: %s",
  (one) =>
    Effect.gen(function* () {
      const [, open, words] = one;
      const { told, left } = yield* answersOpen(open, words, [open[1]]);
      assert.strictEqual(told, "");
      assert.deepEqual(
        left,
        open.map(({ what, to }) => `${what} > ${to}`),
      );
      // Nothing but a yes can't choose another one.
      const plain = yield* answersOpen(open, "Yes.", [open[1]]);
      assert.strictEqual(plain.told, "[Approved by the user] send (Sam): the invoice");
    }).pipe(Effect.scoped),
);

const heads = (told: string) =>
  told.split("\n").filter((line) => line.startsWith("[Approved by the user]"));

it.effect.each([
  ["Yes, just send that one to him.", "the message that it is ready"],
  ["Yes, but only his message.", "the message for him"],
  ["Yes, just to him, and say tomorrow.", "a message that it is ready tomorrow"],
  ["Yes. Maybe the NDA to Sam too.", "the NDA"],
  ["Yes. Maybe the agreement to him too.", "the agreement"],
] as const)(
  "a step for one of them says whom the yes is for, and never what: %s",
  ([words, what]) =>
    Effect.gen(function* () {
      const asked = {
        action: "send",
        what: "a note saying it is ready",
        to: "Sam and Kim",
      } as const;
      const { session, decide, sent, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      yield* decide({ actions: [{ kind: "approve", bubbleId, ...asked }] });
      yield* approvals.shown((yield* session.board).bubbles[0]!.approval!.id, 1);
      const answer = {
        actions: [
          { kind: "approve", bubbleId, action: "send", what, to: "Sam" },
          { kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" },
        ],
      } as const;
      // The model gives the same answer again as the sentence goes on.
      yield* session.hear({ ...said(words, false), id: "u2" });
      yield* decide(answer);
      yield* session.hear({ ...said(words, true), id: "u2" });
      yield* decide(answer);
      yield* TestClock.adjust("1 milli");
      const told = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n\n");
      assert.deepEqual(heads(told), [`[Approved by the user] send (Sam): ${asked.what}`]);
      assert.include(told, `answered: "${words}"`);
      assert.notInclude(told, "changed since");
    }).pipe(Effect.scoped),
);

it.effect("the same answer given again after it counted asks nothing more", () =>
  Effect.gen(function* () {
    const both = { ...INVOICE, to: "Sam and Kim" };
    const words = "Yes, send the one to Sam.";
    const { told, left } = yield* answersOpen([both], words, [NEW_INVOICE], [NEW_INVOICE]);
    assert.deepEqual(heads(told), ["[Approved by the user] send (Sam): the invoice"]);
    assert.deepEqual(left, []);
  }).pipe(Effect.scoped),
);

/** Questions, and answers to them with the steps the model gives, in turn. Each answer says yes. */
const talks = Effect.fnUntraced(function* (
  turns: ReadonlyArray<
    | { readonly asks: Step }
    | { readonly says: string; readonly goesOn?: true; readonly steps: ReadonlyArray<Step> }
  >,
) {
  const { session, decide, sent, approvals } = yield* makeSession();
  const bubbleId = yield* started(session, decide);
  let utterance = 2;
  for (const turn of turns) {
    if ("asks" in turn) {
      yield* decide({ actions: [{ kind: "approve", bubbleId, ...turn.asks }] });
      const { id, version } = (yield* session.board).bubbles[0]!.approval!;
      yield* approvals.shown(id, version);
      continue;
    }
    const isFinal = turn.goesOn !== true;
    yield* session.hear({ ...said(turn.says, isFinal), id: `u${utterance}` });
    yield* decide({
      actions: [
        ...turn.steps.map((step) => ({ kind: "approve" as const, bubbleId, ...step })),
        { kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" },
      ],
    });
    if (isFinal) utterance++;
  }
  yield* TestClock.adjust("1 milli");
  const told = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n\n");
  return { told: heads(told), approval: (yield* session.board).bubbles[0]!.approval };
});
const INVOICE_BOTH = { ...INVOICE, to: "Sam and Kim" };
const CONTRACT_BOTH = { ...CONTRACT, to: "Sam and Kim" };

it.effect("a step called the same as an earlier one still says whom a new yes is for", () =>
  Effect.gen(function* () {
    const him = { says: "Yes, just him.", steps: [{ ...INVOICE, what: "the message" }] };
    const { told } = yield* talks([{ asks: INVOICE_BOTH }, him, { asks: CONTRACT_BOTH }, him]);
    assert.deepEqual(told, [
      "[Approved by the user] send (Sam): the invoice",
      "[Approved by the user] send (Sam): the contract",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("what a yes left out is asked about once they ask for it again", () =>
  Effect.gen(function* () {
    const { told, approval } = yield* talks([
      { asks: INVOICE_BOTH },
      { says: "Yes. Maybe the contract to Sam too.", steps: [CONTRACT] },
      { says: "Yes, do the contract too.", steps: [CONTRACT] },
    ]);
    assert.deepEqual(told, ["[Approved by the user] send (Sam): the invoice"]);
    assert.deepInclude(approval, CONTRACT);
    assert.isUndefined(approval?.approved);
  }).pipe(Effect.scoped),
);

it.effect("a yes for one person holds with another question open for the same people", () =>
  Effect.gen(function* () {
    const notes = { ...INVOICE_BOTH, what: "the notes" };
    const { told, left } = yield* answersOpen([INVOICE_BOTH, notes], "Yes, just him.", [INVOICE]);
    assert.deepEqual(heads(told), ["[Approved by the user] send (Sam): the invoice"]);
    assert.notInclude(told, "changed since");
    assert.deepEqual(left, ["the notes > Sam and Kim"]);
  }).pipe(Effect.scoped),
);

const INVOICE_KIM = { ...INVOICE, to: "Kim" };
it.effect.each([
  ["Yes, send it to Sam", " and Kim.", [INVOICE, INVOICE_KIM], "Sam, Kim"],
  ["Yes, send Sam's", ", no, Kim's.", [INVOICE_KIM], "Kim"],
] as const)("a yes is for whom its whole sentence says: %s%s", ([start, rest, steps, to]) =>
  Effect.gen(function* () {
    const { told } = yield* talks([
      { asks: INVOICE_BOTH },
      { says: start, goesOn: true, steps: [INVOICE] },
      { says: start + rest, steps },
    ]);
    assert.deepEqual(told, [`[Approved by the user] send (${to}): the invoice`]);
  }).pipe(Effect.scoped),
);

it.effect.each([
  ["Yes, send it.", "Lee", ["[Approved by the user] send (Lee): the invoice"]],
  ["Yes, send it to Sam.", "Sam", []],
] as const)("a question that moved on to Lee is only for Lee: %s", ([words, to, approved]) =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    const step = (to: string) => ({ kind: "approve", bubbleId, ...INVOICE, to }) as const;
    const yes = { kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" } as const;
    const shows = Effect.gen(function* () {
      const { id, version } = (yield* session.board).bubbles[0]!.approval!;
      yield* approvals.shown(id, version);
      yield* TestClock.adjust("1 milli");
    });
    yield* decide({ actions: [step("Sam and Kim")] });
    yield* shows;
    yield* session.hear({ ...said("Yes, to Sam", false), id: "u2" });
    yield* decide({ actions: [step("Sam"), yes] });
    yield* session.hear({ ...said("Yes, to Sam, hmm wait.", true), id: "u2" });
    yield* decide({ actions: [{ kind: "keep" }] });
    yield* session.hear({ ...said("Send it to Lee instead.", true), id: "u3" });
    yield* decide({ actions: [step("Lee")] });
    yield* shows;
    yield* session.hear({ ...said(words, true), id: "u4" });
    yield* decide({ actions: [step(to), yes] });
    yield* TestClock.adjust("1 milli");
    const told = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n\n");
    assert.deepEqual(heads(told), [...approved]);
  }).pipe(Effect.scoped),
);

it.effect("a step that could be about either open question changes neither", () =>
  Effect.gen(function* () {
    const open = [
      { ...BUDGET, what: "Budget" },
      { ...BUDGET, what: "Budget 2026 draft" },
    ];
    const steps = [open[0]!, { ...BUDGET, what: "the 2026 Budget draft" }];
    const { told, left } = yield* answersOpen(open, "Yes, the first one.", steps);
    assert.deepEqual(heads(told), ["[Approved by the user] delete (The Hub): Budget"]);
    assert.notInclude(told, "draft");
    assert.deepEqual(left, ["Budget 2026 draft > The Hub"]);
  }).pipe(Effect.scoped),
);

it.effect.each([
  ["Sam Rivera (Slack DM)", "Yes, send it to Sam.", true],
  ["Drive (Work)", "Yes, send it to Drive.", true],
  ["Alex Jensen and Kim Jensen", "Yes, just the one to Kim Jensen.", false],
  ["Sam Lee and Sam Park", "Yes, just the one to Sam Park.", false],
] as const)("asked about %s, a bare %s counts: %s", ([to, words, counts]) =>
  Effect.gen(function* () {
    const { told } = yield* answersOpen([{ ...INVOICE, to }], words, []);
    assert.deepEqual(
      heads(told),
      counts ? [`[Approved by the user] send (${to}): the invoice`] : [],
    );
  }).pipe(Effect.scoped),
);

it.effect("a change that comes with a yes is only made if the answer asks for it", () =>
  Effect.gen(function* () {
    const budget = { ...INVOICE, what: "the budget" };
    const { told } = yield* answersOpen([INVOICE], "Yes. Maybe the budget too.", [budget]);
    assert.deepEqual(heads(told), ["[Approved by the user] send (Sam): the invoice"]);
    assert.include(told, "only if their answer asks for it");
    assert.notInclude(told, "no second yes");
  }).pipe(Effect.scoped),
);

it.effect("another item asked for after an unclear yes is its own question", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    const both = { ...INVOICE, to: "Sam and Kim" };
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...both }] });
    const { id } = (yield* session.board).bubbles[0]!.approval!;
    yield* approvals.shown(id, 1);
    yield* session.hear({ ...said("Yes, just Sam's.", true), id: "u2" });
    yield* decide({ actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" }] });
    yield* session.hear({ ...said("Prepare the contract for Sam.", true), id: "u3" });
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...CONTRACT }] });
    yield* TestClock.adjust("1 milli");
    assert.strictEqual(yield* Queue.size(sent), 0);
    assert.deepInclude((yield* session.board).bubbles[0]!.approval, both);
    yield* approvals.declined(id);
    assert.deepInclude((yield* session.board).bubbles[0]!.approval, CONTRACT);
  }).pipe(Effect.scoped),
);

it.effect("a yes counts once a later answer says for which of them it was", () =>
  Effect.gen(function* () {
    const both = { ...INVOICE, to: "Sam and Kim" };
    const { told, left } = yield* answersOpen([both], "Yes, just Sam's.", [], [NEW_INVOICE]);
    assert.include(told, "[Approved by the user] send (Sam): the invoice");
    assert.notInclude(told, "[Approved by the user] send (Sam and Kim)");
    assert.deepEqual(left, []);
  }).pipe(Effect.scoped),
);

it.effect("what else they said with a yes reaches the bubble", () =>
  Effect.gen(function* () {
    const { told } = yield* answersOpen([INVOICE], "Yes, only the first one.", []);
    assert.include(told, 'answered: "Yes, only the first one."');
  }).pipe(Effect.scoped),
);

it.effect("a yes with a new step for somebody else still counts when they asked for that one", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...INVOICE }] });
    yield* approvals.shown((yield* session.board).bubbles[0]!.approval!.id, 1);
    yield* session.hear({ ...said("Yes, and text Kim the notes.", true), id: "u2" });
    yield* decide({
      actions: [
        { kind: "approved", bubbleId, via: "spoken-yes", words: "Yes" },
        { kind: "approve", bubbleId, action: "send", what: "the notes", to: "Kim" },
        { kind: "approved", bubbleId, via: "instruction", words: "text Kim the notes" },
      ],
    });
    yield* TestClock.adjust("1 milli");
    const told = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n\n");
    assert.include(told, "[Approved by the user] send (Sam): the invoice");
    assert.include(told, "[Approved by the user] send (Kim): the notes");
  }).pipe(Effect.scoped),
);

it.effect("a settled yes leaves an instruction in the same answer waiting for its own words", () =>
  Effect.gen(function* () {
    const { session, decide, sent, launches } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* Queue.take(launches);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
    yield* session.hear({ ...said("yes", true), id: "u2" });
    yield* session.hear({ ...said("delete the project spring"), id: "u3" });
    yield* decide({
      actions: [
        { kind: "approved", bubbleId, via: "spoken-yes", words: "yes" },
        {
          kind: "start",
          goal: "Delete the project spring",
          clear: { action: "delete", what: "Spring", to: "The Hub" },
        },
      ],
    });
    assert.include((yield* Queue.take(sent)).text, "send (Sam)");
    assert.isUndefined((yield* Queue.take(launches)).approved);
  }).pipe(Effect.scoped),
);

it.effect("an instruction that grows while it is heard is approved as it ended", () =>
  Effect.gen(function* () {
    const { session, decide, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    const say = (text: string, final = false) => session.hear({ ...said(text, final), id: "u2" });
    yield* say("send Sam the spring");
    yield* decide(clearly(bubbleId, "The spring"));
    // The first words settle before the model has read the last one.
    yield* say("send Sam the spring notes");
    yield* say("send Sam the spring notes");
    yield* say("send Sam the spring notes");
    assert.strictEqual(yield* mayStep(approvals), "refused");
    yield* decide(clearly(bubbleId, "The spring notes"));
    yield* say("send Sam the spring notes", true);
    assert.strictEqual(
      (yield* Queue.take(sent)).text,
      "[Approved by the user] send (Sam): The spring notes",
    );
    assert.strictEqual(yield* mayStep(approvals), "approved");
  }).pipe(Effect.scoped),
);

/** A bubble that may text Sam only once they said so, and an utterance that says it. */
const instructing = Effect.gen(function* () {
  const made = yield* makeSession();
  const { session, decide, sent, approvals, reads } = made;
  const bubbleId = yield* started(session, decide);
  yield* Queue.takeAll(reads);
  const say = Effect.fnUntraced(function* (text: string, final = false, id = "u2") {
    // Speech recognition repeats itself, and the words count as settled after that.
    for (const _ of final ? [1] : [1, 2, 3]) yield* session.hear({ ...said(text, final), id });
  });
  const clear = decide(clearly(bubbleId));
  const alone = decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
  const keep = decide({ actions: [{ kind: "keep" }] });
  const step = Effect.gen(function* () {
    yield* TestClock.adjust("1 milli");
    if ((yield* Queue.size(sent)) > 0) return "sent";
    if ((yield* mayStep(approvals)) === "approved") return "broken";
    const { approval } = (yield* session.board).bubbles[0]!;
    return approval === undefined ? "nothing" : "asked";
  });
  return { ...made, bubbleId, say, clear, alone, keep, step };
});

const THE_DEMO = { action: "delete", what: "the old demo project", to: "The Hub" } as const;
/** A bubble whose question about a deletion comes up at `asksAt`, while its request is being said. */
const askedMidSentence = Effect.fnUntraced(function* (request: string, asksAt: string) {
  const made = yield* instructing;
  const { say, decide, bubbleId, session, sent, approvals } = made;
  const yes = decide({
    actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }],
  });
  const instruct = (words?: string, step: Step = THE_DEMO) =>
    decide({
      actions: [
        { kind: "approve", bubbleId, ...step },
        { kind: "approved", bubbleId, via: "instruction", ...(words && { words }) },
      ],
    });
  const calls = approvals.check({
    threadId: THREAD,
    action: "delete",
    tool: "t3_project_delete",
    input: { projectId: "p-demo" },
  });
  const question = Effect.map(session.board, ({ bubbles }) => {
    const { approval } = bubbles[0]!;
    return approval && { ...approval, approved: approval.approved !== undefined };
  });
  yield* say(asksAt);
  yield* decide({ actions: [{ kind: "approve", bubbleId, ...THE_DEMO }] });
  const asked = yield* question;
  yield* TestClock.adjust("1 second");
  yield* say(request, true);
  yield* TestClock.adjust("300 millis");
  return {
    ...made,
    yes,
    instruct,
    calls,
    question,
    asked,
    told: Effect.map(Queue.clear(sent), (all) => all.length),
  };
});

it.effect.each([
  ["quoted", "Delete the old demo project, but ask me before you do it."],
  ["its first half quoted", "Delete the old demo project"],
  ["its second half quoted", "before you do it"],
  ["without a quote", undefined],
])("a sentence that asks to be asked first doesn't answer its own question: %s", ([, words]) =>
  Effect.gen(function* () {
    const { instruct, calls, question, asked, told, say, yes } = yield* askedMidSentence(
      "Delete the old demo project, but ask me before you do it.",
      "Delete the old demo project, but ask me",
    );
    yield* instruct(words);
    // The same question, so it neither flickers nor is read out again.
    assert.deepStrictEqual(yield* question, asked);
    yield* TestClock.adjust("1500 millis");
    assert.strictEqual(yield* calls, "refused");
    yield* TestClock.adjust("500 millis");
    assert.strictEqual(yield* calls, "refused");
    assert.strictEqual(yield* told, 0);
    assert.deepStrictEqual(yield* question, asked);
    yield* say("yes", true, "u3");
    yield* yes;
    assert.strictEqual(yield* calls, "approved");
  }).pipe(Effect.scoped),
);

it.effect.each(["yes", "delete it now", "Delete the old demo project."])(
  "a clear request whose question came up before its end goes through on %s",
  (after) =>
    Effect.gen(function* () {
      const request = "Delete the old demo project.";
      const { instruct, calls, question, asked, told, say, yes } = yield* askedMidSentence(
        request,
        "Delete the old demo",
      );
      yield* instruct(request);
      assert.strictEqual(yield* calls, "refused");
      assert.strictEqual(yield* told, 0);
      assert.deepStrictEqual(yield* question, asked);
      yield* say(after, true, "u3");
      yield* after === "yes" ? yes : instruct(after);
      assert.strictEqual(yield* told, 1);
      assert.strictEqual(yield* calls, "approved");
    }).pipe(Effect.scoped),
);

const THE_NOTES = { action: "delete", what: "the notes", to: "Drive" } as const;

it.effect.each([
  ["another kind of step", SEND_SAM, "alone", true],
  ["another thing, beside the first one's own instruction", THE_NOTES, "both", true],
  ["the same in other words", { ...THE_DEMO, what: "project old-demo", to: "it" }, "alone", false],
  ["the same in other words, beside it", { ...THE_DEMO, what: "project old-demo" }, "named", false],
] as const)("what a sentence with a question also asks for: %s", ([, step, first, goes]) =>
  Effect.gen(function* () {
    const request = "Delete the old demo project and do that too.";
    const { decide, bubbleId, told, question, asked } = yield* askedMidSentence(
      request,
      "Delete the old demo project",
    );
    const given = { kind: "approved", bubbleId, via: "instruction", words: request } as const;
    yield* decide({
      actions: [
        ...(first === "alone" ? [] : [{ kind: "approve", bubbleId, ...THE_DEMO } as const]),
        ...(first === "both" ? [given] : []),
        { kind: "approve", bubbleId, ...step },
        given,
      ],
    });
    assert.strictEqual(yield* told, goes ? 1 : 0);
    assert.deepStrictEqual(yield* question, asked);
  }).pipe(Effect.scoped),
);

it.effect("a question about Sam leaves the clear message to Kim in the same sentence alone", () =>
  Effect.gen(function* () {
    const { alone, say, decide, bubbleId, session, sent } = yield* instructing;
    yield* say("Text Sam I'm late");
    yield* alone;
    yield* TestClock.adjust("1 second");
    yield* say("Text Sam I'm late and text Kim the notes.", true);
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, action: "send", what: "The notes", to: "Kim" },
        { kind: "approved", bubbleId, via: "instruction", words: "text Kim the notes" },
      ],
    });
    assert.include((yield* Queue.take(sent)).text, "send (Kim)");
    const [bubble] = (yield* session.board).bubbles;
    assert.strictEqual(bubble?.approval?.to, "Sam");
    assert.isUndefined(bubble?.approval?.approved);
  }).pipe(Effect.scoped),
);

it.effect(
  "a sentence doesn't answer its question from another bubble, nor one behind another",
  () =>
    Effect.gen(function* () {
      const request = "Delete the old demo project and the notes, but ask me first.";
      const { instruct, decide, bubbleId, launches, told, session } = yield* askedMidSentence(
        request,
        "Delete the old demo project",
      );
      yield* decide({
        actions: [
          { kind: "approve", bubbleId, ...THE_DEMO },
          { kind: "approve", bubbleId, ...THE_NOTES },
        ],
      });
      yield* instruct(request, THE_NOTES);
      assert.strictEqual(yield* told, 0);
      yield* Queue.clear(launches);
      yield* decide({
        actions: [
          { kind: "pop", bubbleId },
          { kind: "start", goal: "Delete it", clear: { ...THE_DEMO, words: request } },
        ],
      });
      assert.isUndefined((yield* Queue.take(launches)).approved);
      assert.isUndefined((yield* session.board).bubbles.at(-1)?.approval?.approved);
    }).pipe(Effect.scoped),
);

it.effect.each(["closed", "corrected", "closed and reworded", "called a yes"] as const)(
  "a sentence that asks to be asked first doesn't answer a question that is %s",
  (how) =>
    Effect.gen(function* () {
      const request = "Delete the old demo project, but ask me before you do it.";
      const { instruct, decide, bubbleId, launches, told, calls, session } =
        yield* askedMidSentence(request, "Delete the old demo project, but ask me");
      yield* Queue.clear(launches);
      const start = (clear: Step) =>
        ({ kind: "start", goal: "Delete it", clear: { ...clear, words: request } }) as const;
      if (how === "closed") {
        yield* decide({ actions: [{ kind: "pop", bubbleId }] });
        yield* decide({ actions: [start(THE_DEMO)] });
      } else if (how === "corrected") {
        yield* decide({ actions: [{ kind: "steer", bubbleId, text: "Delete the demo" }] });
        yield* told;
        yield* instruct(request);
      } else if (how === "closed and reworded") {
        const reworded = { ...THE_DEMO, what: "project old-demo" };
        yield* decide({ actions: [{ kind: "pop", bubbleId }, start(reworded)] });
      } else {
        yield* decide({
          actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: request }],
        });
      }
      assert.strictEqual(yield* told, 0);
      assert.isTrue((yield* Queue.clear(launches)).every(({ approved }) => approved === undefined));
      assert.strictEqual(yield* calls, "refused");
      assert.isUndefined((yield* session.board).bubbles.at(-1)?.approval?.approved);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["without a quote, after a pause", "But ask me before you do it.", "instruction", undefined],
  ["without a quote, after other talk", "What's the weather like?", "instruction", undefined],
  ["with a quote nobody said", "What's the weather like?", "instruction", "delete that demo"],
  ["as a yes, by its second half", undefined, "spoken-yes", "before you do it"],
] as const)("words from before a question don't answer it: %s", ([, next, via, words]) =>
  Effect.gen(function* () {
    const { decide, bubbleId, told, say, yes, question, asked } = yield* askedMidSentence(
      "Delete the old demo project, but ask me before you do it.",
      "Delete the old demo project, but ask me",
    );
    if (next !== undefined) yield* say(next, true, "u3");
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, ...THE_DEMO },
        { kind: "approved", bubbleId, via, ...(words && { words }) },
      ],
    });
    assert.strictEqual(yield* told, 0);
    assert.deepStrictEqual(yield* question, asked);
    yield* say("yes", true, "u4");
    yield* yes;
    assert.strictEqual(yield* told, 1);
  }).pipe(Effect.scoped),
);

it.effect.each(["instruction", "spoken-yes"] as const)(
  "a yes that goes on answers a question in the same breath: %s",
  (via) =>
    Effect.gen(function* () {
      const { decide, bubbleId, told } = yield* askedMidSentence(
        "Delete the old demo project, yes, delete it.",
        "Delete the old demo project",
      );
      yield* decide({ actions: [{ kind: "approved", bubbleId, via, words: "yes, delete it" }] });
      assert.strictEqual(yield* told, 1);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["nobody said", undefined, 0],
  ["that was heard as another word", "Yep.", 1],
] as const)("a quoted yes %s", ([, next, approved]) =>
  Effect.gen(function* () {
    const { instruct, told, say } = yield* askedMidSentence(
      "Okay, delete the old demo project, but ask me first.",
      "Okay, delete the old demo project",
    );
    if (next !== undefined) yield* say(next, true, "u3");
    yield* instruct("yes");
    assert.strictEqual(yield* told, approved);
  }).pipe(Effect.scoped),
);

it.effect.each(["right away", "right away but ask me first", "sure you ask me first"])(
  "a word of the request that is also a yes doesn't answer its question: %s",
  (words) =>
    Effect.gen(function* () {
      const { decide, bubbleId, told } = yield* askedMidSentence(
        `Delete the old demo project ${words.startsWith("sure") ? "but make " : ""}${words}`,
        "Delete the old demo project",
      );
      for (const via of ["instruction", "spoken-yes"] as const)
        yield* decide({ actions: [{ kind: "approved", bubbleId, via, words }] });
      assert.strictEqual(yield* told, 0);
    }).pipe(Effect.scoped),
);

it.effect.each(["instruction", "spoken-yes"] as const)(
  "a sentence doesn't answer an older question that it changed: %s",
  (via) =>
    Effect.gen(function* () {
      const { alone, say, decide, bubbleId, session, sent } = yield* instructing;
      yield* alone;
      yield* TestClock.adjust("5 seconds");
      const contract = { kind: "approve", bubbleId, ...SEND_SAM, what: "The contract" } as const;
      yield* say("Send Sam the contract instead");
      yield* decide({ actions: [contract] });
      yield* TestClock.adjust("1 second");
      const request = "Send Sam the contract instead, but ask me first.";
      yield* say(request, true);
      yield* decide({
        actions: [contract, { kind: "approved", bubbleId, via, words: request }],
      });
      assert.strictEqual(yield* Queue.size(sent), 0);
      assert.isUndefined((yield* session.board).bubbles[0]?.approval?.approved);
      yield* say("yes, send it", true, "u3");
      yield* decide({
        actions: [{ kind: "approved", bubbleId, via: "instruction", words: "yes, send it" }],
      });
      assert.include((yield* Queue.take(sent)).text, "send (Sam): The contract");
    }).pipe(Effect.scoped),
);

it.effect.each(["alone", "keep"] as const)(
  "a request that goes on into something else sends nothing: %s",
  (answer) =>
    Effect.gen(function* () {
      const made = yield* instructing;
      const { say, clear, step } = made;
      yield* say("text Sam that I'm running late");
      yield* clear;
      yield* say("text Sam that I'm running late but check with me");
      yield* made[answer];
      assert.notStrictEqual(yield* step, "sent");
      yield* say("text Sam that I'm running late but check with me first", true);
      assert.notStrictEqual(yield* step, "sent");
      yield* made[answer];
      assert.strictEqual(yield* step, "asked");
    }).pipe(Effect.scoped),
);

it.effect("a clear request counts as its sentence ends, and not in a pause before that", () =>
  Effect.gen(function* () {
    const { say, clear, step } = yield* instructing;
    yield* say("text Sam that I'm running late");
    yield* clear;
    assert.strictEqual(yield* step, "nothing");
    // "um" is worth no answer of its own.
    yield* say("text Sam that I'm running late um", true);
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect("a clear request that goes on counts once the model gives it again", () =>
  Effect.gen(function* () {
    const { say, clear, step } = yield* instructing;
    yield* say("text Sam that I'm running late");
    yield* clear;
    yield* say("text Sam that I'm running late please");
    yield* clear;
    assert.strictEqual(yield* step, "nothing");
    yield* say("text Sam that I'm running late please", true);
    assert.strictEqual(yield* step, "sent");
  }).pipe(Effect.scoped),
);

it.effect.each(["again", "alone", "keep"] as const)(
  "a request without the words that could still change waits for the next answer: %s",
  (answer) =>
    Effect.gen(function* () {
      const { session, decide, bubbleId, say, alone, keep, step } = yield* instructing;
      const part = "text Sam that I'm running late";
      const whole = `${part} and bring cake`;
      yield* say(part);
      yield* session.hear({ ...said(whole), id: "u2" });
      yield* decide(clearly(bubbleId, "Running late", part));
      yield* say(whole, true);
      assert.strictEqual(yield* step, "nothing");
      yield* { again: decide(clearly(bubbleId, "Late, with cake", whole)), alone, keep }[answer];
      assert.strictEqual(yield* step, answer === "again" ? "sent" : "asked");
    }).pipe(Effect.scoped),
);

it.effect.each(["by click", "by click, for a new bubble", "by voice"] as const)(
  "a No %s holds when the step is then approved from what was said before it",
  (how) =>
    Effect.gen(function* () {
      const { session, decide, bubbleId, say, alone, approvals, sent } = yield* instructing;
      const words = "text Sam that I'm running late";
      const again = decide(
        how === "by click"
          ? clearly(bubbleId, "Running late", words)
          : { actions: [{ kind: "start", goal: "Tell Sam", clear: { ...SEND_SAM, words } }] },
      );
      const newest = Effect.map(session.board, ({ bubbles }) => bubbles.at(-1)!.approval);
      yield* say(words, true);
      yield* alone;
      if (how === "by voice") {
        yield* say("no don't", true, "u3");
        yield* decide({ actions: [{ kind: "pop", bubbleId }] });
      } else yield* approvals.declined((yield* newest)!.id);
      yield* TestClock.adjust("1 milli");
      yield* Queue.clear(sent);
      yield* again;
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual(yield* Queue.size(sent), 0);
      assert.isUndefined((yield* newest)?.approved);
      // Asked for once more, it goes out.
      yield* say(words, true, "u4");
      yield* again;
      yield* TestClock.adjust("1 milli");
      assert.isDefined((yield* newest)?.approved);
    }).pipe(Effect.scoped),
);

it.effect("a No to a refused call's question is over once nobody can quote what came before", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, keep, approvals } = yield* instructing;
    const approval = Effect.map(session.board, ({ bubbles }) => bubbles[0]!.approval);
    yield* say("write to Sam", true);
    yield* approvals.check({
      threadId: THREAD,
      action: "send",
      tool: "t3_messaging_send",
      input: { personId: "p-sam", text: "Running late" },
    });
    yield* keep;
    yield* approvals.declined((yield* approval)!.id);
    yield* TestClock.adjust("1 minute");
    yield* say("text Kim the notes", true, "u3");
    const forKim = { action: "send", what: "The notes", to: "Kim" } as const;
    const words = "send Kim those notes";
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, ...forKim },
        { kind: "approved", bubbleId, via: "instruction", words },
      ],
    });
    assert.isDefined((yield* approval)?.approved);
  }).pipe(Effect.scoped),
);

it.effect("a No to a named step holds after what they said before it is forgotten", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, approvals } = yield* instructing;
    const approval = Effect.map(session.board, ({ bubbles }) => bubbles[0]!.approval);
    const forSam = { action: "send", what: "Running late", to: "Sam" } as const;
    yield* say("write to Sam", true);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...forSam }] });
    yield* approvals.declined((yield* approval)!.id);
    yield* TestClock.adjust("1 minute");
    yield* say("what is the weather", true, "u3");
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, ...forSam },
        { kind: "approved", bubbleId, via: "instruction", words: "send it to Sam" },
      ],
    });
    assert.isUndefined((yield* approval)?.approved);
  }).pipe(Effect.scoped),
);

it.effect("a request is read to its end also when something was typed before that", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, say, keep, step, reads } = yield* instructing;
    const part = "text Sam that I'm running late";
    yield* say(part);
    yield* session.hear({ ...said(`${part} and bring cake`), id: "u2" });
    yield* decide(clearly(bubbleId, "Running late", part));
    yield* session.hear({ id: "typed:1", text: "open Stripe", final: true, typed: true });
    yield* decide(clearly(bubbleId, "Running late", part));
    yield* Queue.clear(reads);
    yield* say(`${part} and bring cake`, true);
    assert.strictEqual(yield* Queue.size(reads), 1);
    yield* keep;
    assert.strictEqual(yield* step, "asked");
  }).pipe(Effect.scoped),
);

it.effect.each(["sleeps", "loses its model"] as const)(
  "a request whose sentence never ended is a question when Tandem %s",
  (how) =>
    Effect.gen(function* () {
      const { session, decide, events, say, clear, step } = yield* instructing;
      yield* say("text Sam that I'm running late");
      yield* clear;
      if (how === "sleeps") {
        yield* decide({ actions: [{ kind: "listen", state: "sleeping" }] });
      } else {
        yield* Queue.offer(events, { kind: "failed", reason: "The model is away." });
        yield* session.boards.pipe(
          Stream.filter(({ path }) => path === "thread"),
          Stream.runHead,
        );
        yield* session.opened;
      }
      assert.strictEqual(yield* step, "asked");
    }).pipe(Effect.scoped),
);

it.effect("a yes that answered one step approves no new one, whatever the model calls it", () =>
  Effect.gen(function* () {
    const { session, decide, bubbleId, alone, say, sent } = yield* instructing;
    yield* alone;
    yield* say("yes, and text Kim the notes", true);
    yield* decide({ actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }] });
    assert.include((yield* Queue.take(sent)).text, "send (Sam)");
    const kim = { action: "send", what: "The notes", to: "Kim" } as const;
    const asks = (words: string) =>
      decide({
        actions: [
          { kind: "approve", bubbleId, ...kim },
          { kind: "approved", bubbleId, via: "instruction", words },
        ],
      });
    yield* decide({
      actions: [{ kind: "start", goal: "Text Kim", clear: { ...kim, words: "yes" } }],
    });
    const other = (yield* session.board).bubbles[1]!;
    assert.strictEqual(other.approval?.to, "Kim");
    assert.isUndefined(other.approval?.approved);
    yield* asks("yes");
    assert.deepStrictEqual(yield* lateNews(decide, sent), []);
    yield* asks("yes, and");
    assert.deepStrictEqual(yield* lateNews(decide, sent), []);
    // Its own words still do.
    yield* asks("text Kim the notes");
    assert.include((yield* Queue.take(sent)).text, "send (Kim)");
  }).pipe(Effect.scoped),
);

it.effect.each(["asks", "asks and approves", "approves"] as const)(
  "a bubble closed by the answer that %s about its step keeps it as a question",
  (how) =>
    Effect.gen(function* () {
      const { decide, bubbleId, alone, say, approvals, session, sent } = yield* instructing;
      if (how === "approves") yield* alone;
      else assert.strictEqual(yield* mayStep(approvals), "refused");
      yield* say(how === "approves" ? "yes never mind" : "text Sam I'm late never mind", true);
      const ask = { kind: "approve", bubbleId, ...SEND_SAM } as const;
      const approved = {
        asks: [],
        "asks and approves": [{ via: "instruction", words: "text Sam I'm late" }],
        approves: [{ via: "spoken-yes", words: "yes" }],
      } as const;
      yield* decide({
        actions: [
          { kind: "pop", bubbleId, why: "finished" },
          ...(how === "approves" ? [] : [ask]),
          ...approved[how].map((one) => ({ kind: "approved", bubbleId, ...one }) as const),
        ],
      });
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      const [bubble] = (yield* session.board).bubbles;
      assert.strictEqual(bubble?.approval?.to, "Sam");
      assert.isUndefined(bubble?.approval?.approved);
    }).pipe(Effect.scoped),
);

it.effect("a clear request in a slip counts once the slip repeats it on the whole sentence", () =>
  Effect.gen(function* () {
    const { session, decide, launches, sent } = yield* makeSession();
    const slip = decide({
      actions: [{ kind: "keep" }],
      slip: { action: "Text", target: "Sam", clear: SEND_SAM },
    });
    yield* session.hear(said("text Sam"));
    yield* slip;
    assert.isUndefined((yield* Queue.take(launches)).approved);
    yield* session.hear(said("text Sam I'm late"));
    yield* slip;
    yield* session.hear(said("text Sam I'm late", true));
    assert.include((yield* Queue.take(sent)).text, "[Approved by the user] send (Sam)");
  }).pipe(Effect.scoped),
);

it.effect("a finished request is a question when the next sentence takes it back in time", () =>
  Effect.gen(function* () {
    const { say, clear, alone, step } = yield* instructing;
    yield* say("text Sam that I'm running late", true);
    yield* say("but check with me first", false, "u3");
    yield* clear;
    assert.strictEqual(yield* step, "nothing");
    yield* say("but check with me first okay", false, "u3");
    yield* alone;
    yield* say("but check with me first okay", true, "u3");
    assert.strictEqual(yield* step, "asked");
  }).pipe(Effect.scoped),
);

it.effect.each(["sleeps", "loses its model"] as const)(
  "an approval still being heard never counts later: Tandem %s",
  (how) =>
    Effect.gen(function* () {
      const { session, decide, events, sent, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      yield* session.hear({ ...said("send it to Sam"), id: "u2" });
      yield* decide(clearly(bubbleId));
      if (how === "sleeps") {
        yield* decide({ actions: [{ kind: "listen", state: "sleeping" }] });
      } else {
        yield* Queue.offer(events, { kind: "failed", reason: "The model is away." });
        yield* session.boards.pipe(
          Stream.filter(({ path }) => path === "thread"),
          Stream.runHead,
        );
        yield* session.opened;
      }
      yield* TestClock.adjust("2 hours");
      yield* session.listens("listening");
      yield* session.hear({ ...said("what's the weather", true), id: "u3" });
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      assert.strictEqual(yield* mayStep(approvals), "refused");
    }).pipe(Effect.scoped),
);

it.effect("a used approval ends with its work, unless the next run is the session's own", () =>
  Effect.gen(function* () {
    const { session, decide, threadEvents, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* session.hear({ ...said("send it to Sam", true), id: "u2" });
    yield* decide(clearly(bubbleId));
    yield* Queue.take(sent);
    const finishThenStart = Effect.fnUntraced(function* (own: boolean) {
      const statuses = yield* session.boards.pipe(
        Stream.map(({ bubbles }) => bubbles[0]?.status),
        Stream.dropWhile((status) => status !== "Done"),
        Stream.filter((status) => status === "Working"),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Queue.offer(threadEvents, {
        kind: "run",
        threadId: THREAD,
        runId: RunId.make("run:1"),
        status: "completed",
      });
      yield* Queue.offer(threadEvents, { kind: "started", threadId: THREAD, own });
      yield* Fiber.join(statuses);
      return yield* mayStep(approvals);
    });
    assert.strictEqual(yield* finishThenStart(true), "approved");
    assert.strictEqual(yield* finishThenStart(false), "refused");
  }).pipe(Effect.scoped),
);

it.effect("a bubble's first step waits until the board knows its thread", () =>
  Effect.gen(function* () {
    const recorded = yield* Deferred.make<void>();
    const { decide, launches, reads, approvals } = yield* makeSession(
      undefined,
      Deferred.await(recorded),
    );
    yield* decide({ actions: [{ kind: "start", goal: "Text Sam", clear: SEND_SAM }] });
    yield* Queue.take(launches);
    const early = yield* mayStep(approvals).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.succeed(recorded, undefined);
    assert.strictEqual(yield* Fiber.join(early), "approved");
    assert.strictEqual(yield* Queue.size(reads), 0);
  }).pipe(Effect.scoped),
);

it.effect("tells a bubble from before a restart that nobody will be asked", () =>
  Effect.gen(function* () {
    const { reads, approvals } = yield* makeSession();
    const verdict = yield* mayStep(approvals);
    assert.strictEqual(yield* Queue.size(reads), 0);
    assert.notInclude(TandemApprovals.refusal(verdict) ?? "", "asks them");
    assert.include(TandemApprovals.refusal(verdict) ?? "", "Not done");
  }).pipe(Effect.scoped),
);

it.effect("calls off a corrected bubble's desktop work before its next message goes out", () =>
  Effect.gen(function* () {
    const { session, decide, sent, queue } = yield* makeSession("conflict");
    const bubbleId = yield* started(session, decide);
    const lease = yield* queue.acquire(THREAD);
    const called = yield* Ref.make(false);
    yield* queue.onDrop(Ref.set(called, true));
    yield* decide({ actions: [{ kind: "steer", bubbleId, text: "Use Stripe" }] });
    yield* Queue.take(sent);
    assert.isTrue(yield* Ref.get(called));
    yield* queue.release(lease!);
  }).pipe(Effect.scoped),
);

it("keeps a bubble at work while its next run waits to start", () => {
  const [old, next] = [RunId.make("run:old"), RunId.make("run:next")];
  const ended = {
    kind: "run",
    threadId: THREAD,
    runId: old,
    status: "interrupted",
  } as const;
  assert.isTrue(TandemBubbles.wasReplaced(ended, { latestRunId: next }));
  assert.isFalse(TandemBubbles.wasReplaced(ended, { latestRunId: old }));
  const read = { ...ended, status: "completed" } as const;
  assert.isTrue(TandemBubbles.wasReplaced(read, { latestRunId: next }));
  // Words that waited for the turn to start leave their own run once they join it.
  const joined = { ...ended, runId: next, status: "cancelled" } as const;
  assert.isTrue(TandemBubbles.wasReplaced(joined, { latestRunId: old }));
  assert.isFalse(TandemBubbles.wasReplaced(joined, { latestRunId: next }));
});

const finishes = Effect.fnUntraced(function* (
  { board, boards }: TandemSession.TandemSession["Service"],
  threadEvents: Queue.Enqueue<TandemBubbles.BubbleEvent>,
  status: "completed" | "interrupted" = "completed",
) {
  yield* Queue.offer(threadEvents, {
    kind: "run",
    threadId: THREAD,
    runId: RunId.make("run:1"),
    status,
  });
  yield* boards.pipe(
    Stream.filter(({ bubbles }) => bubbles[0]?.state === "landed"),
    Stream.runHead,
  );
  return yield* board;
});

it.effect.each(["instruction", "spoken-yes"] as const)(
  "words that never got their end approve nothing once something else is said: %s",
  (via) =>
    Effect.gen(function* () {
      const { session, decide, sent, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
      yield* session.hear({ ...said("yes send it"), id: "u2" });
      yield* decide({ actions: [{ kind: "approved", bubbleId, via }] });
      // The helper crashed, so nobody knows how that ended.
      yield* TestClock.adjust("2 hours");
      yield* session.hear({ ...said("what's the weather", true), id: "u3" });
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      assert.strictEqual(yield* mayStep(approvals), "refused");
    }).pipe(Effect.scoped),
);

it.effect("words nobody could read are in the next question, however late it comes", () =>
  Effect.gen(function* () {
    const { session, decide, events, reads, sent, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* session.hear({ ...said("send it to Sam"), id: "u2" });
    yield* decide(clearly(bubbleId));
    yield* session.hear({ ...said("send it to Sam actually don't send it", true), id: "u2" });
    yield* Queue.offer(events, { kind: "undecided" });
    yield* TestClock.adjust("40 seconds");
    // News that has nothing to do with those words, which an unreadable answer is about too.
    yield* session.noted("Task 1 finished.");
    yield* Queue.offer(events, { kind: "undecided" });
    yield* Queue.takeAll(reads);
    yield* session.reported(THREAD, "The text to Sam is ready.");
    assert.include(yield* Queue.take(reads), "actually don't send it");
    yield* decide({ actions: [{ kind: "keep" }] });
    assert.deepStrictEqual(yield* lateNews(decide, sent), []);
    assert.strictEqual(yield* mayStep(approvals), "refused");
  }).pipe(Effect.scoped),
);

it.effect("a clear request is a question once nobody could read how it went on", () =>
  Effect.gen(function* () {
    const { session, decide, events, sent } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* session.hear({ ...said("send it to Sam"), id: "u2" });
    yield* decide(clearly(bubbleId));
    yield* session.hear({ ...said("send it to Sam please", true), id: "u2" });
    yield* Queue.offer(events, { kind: "undecided" });
    yield* TestClock.adjust("10 minutes");
    const { approval } = (yield* session.board).bubbles[0]!;
    assert.isTrue(approval !== undefined && approval.approved === undefined);
    yield* session.hear({ ...said("yes", true), id: "u3" });
    yield* decide({ actions: [{ kind: "approved", bubbleId, via: "spoken-yes", words: "yes" }] });
    assert.include((yield* Queue.take(sent)).text, "send (Sam): Running late");
  }).pipe(Effect.scoped),
);

it.effect.each(["asked", "heard", "approved", "corrected", "checked", "finished"] as const)(
  "stop ends a send at once, whatever became of it so far: %s",
  (stage) =>
    Effect.gen(function* () {
      const goesOn = yield* Deferred.make<void>();
      const waits = (at: typeof stage) => (at === stage ? Deferred.await(goesOn) : Effect.void);
      const made = yield* makeSession("conflict", waits("checked"), waits("corrected"));
      const { session, decide, sent, launches, interrupted, threadEvents, approvals } = made;
      const inBackground = Effect.forkChild({ startImmediately: true });
      let first = mayStep(approvals);
      if (stage === "checked") {
        yield* session.hear(said("send it to Sam", true));
        yield* decide({ actions: [{ kind: "start", goal: "Text Sam", clear: SEND_SAM }] });
        yield* Queue.take(launches);
        first = Fiber.join(yield* first.pipe(inBackground));
      } else {
        yield* started(session, decide);
        yield* session.hear({ ...said("send it to Sam", stage !== "heard"), id: "u2" });
        yield* decide(
          stage === "asked"
            ? { actions: [{ kind: "approve", bubbleId: "b1", ...SEND_SAM }] }
            : clearly("b1"),
        );
        // The message with the approval starts a turn, which can still be queued behind another.
        if (stage === "finished") yield* finishes(session, threadEvents);
        if (stage === "corrected") {
          const steer = { kind: "steer", bubbleId: "b1", text: "Ask Kim" } as const;
          yield* decide({ actions: [steer] }).pipe(inBackground);
        }
      }
      const stop = yield* session.stop.pipe(inBackground);
      if (stage !== "checked") assert.strictEqual(yield* first, "refused");
      yield* Deferred.succeed(goesOn, undefined);
      yield* Fiber.join(stop);
      assert.strictEqual(yield* first, "refused");
      assert.strictEqual(yield* Queue.take(interrupted), THREAD);
      const { approval, status } = (yield* session.board).bubbles[0]!;
      assert.isUndefined(approval);
      assert.strictEqual(status, stage === "finished" ? "Done" : "Stopped");

      yield* lateNews(decide, sent);
      yield* session.hear({ ...said("yes what's the weather", true), id: "u3" });
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      assert.strictEqual(yield* mayStep(approvals), "refused");
      yield* session.hear({ ...said("okay send it to Sam", true), id: "u4" });
      yield* decide(clearly("b1", SEND_SAM.what, "okay send it to Sam"));
      assert.include((yield* Queue.take(sent)).text, "send (Sam): Running late");
      assert.strictEqual(yield* mayStep(approvals), "approved");
    }).pipe(Effect.scoped),
);

// Each approval case needs a fresh launch. Repeating the goal in one session reuses the bubble.
it.effect.each(["send it to Sam", undefined, "keep going"])(
  "work after Stop needs words from after it for approval, quoting %s",
  (words) =>
    Effect.gen(function* () {
      const { session, decide, launches } = yield* makeSession();
      yield* session.hear(said("send it to Sam", true));
      yield* session.stop;
      yield* session.hear({ ...said("keep going", true), id: "u2" });
      yield* decide({
        actions: [
          { kind: "start", goal: "Text Sam", clear: { ...SEND_SAM, ...(words && { words }) } },
        ],
      });
      const { approved } = yield* Queue.take(launches);
      if (words === "keep going") assert.include(approved, "send (Sam)");
      else {
        assert.isUndefined(approved);
        assert.include((yield* session.board).bubbles[0]?.approval, SEND_SAM);
      }
    }).pipe(Effect.scoped),
);

it.effect.each([undefined, "send it to Sam"])(
  "an old request is a question after Stop, however long ago it was, quoting %s",
  (words) =>
    Effect.gen(function* () {
      const { session, decide, sent, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      yield* session.hear({ ...said("send it to Sam", true), id: "u2" });
      yield* session.stop;
      yield* TestClock.adjust("40 seconds");
      yield* session.hear({ ...said("what is on my calendar", true), id: "u3" });
      yield* decide(clearly(bubbleId, SEND_SAM.what, words ?? "send this to Sam"));
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      assert.include((yield* session.board).bubbles[0]?.approval, SEND_SAM);
      assert.strictEqual(yield* mayStep(approvals), "refused");
    }).pipe(Effect.scoped),
);

it.effect("a cancel that never ends holds up neither the board nor what is asked for next", () =>
  Effect.gen(function* () {
    const { session, decide, sent } = yield* makeSession(undefined, undefined, undefined, {
      known: true,
      cancel: Effect.never,
    });
    const bubbleId = yield* started(session, decide);
    yield* session.stop;
    assert.strictEqual((yield* session.board).bubbles[0]?.status, "Stopped");
    yield* session.hear({ ...said("keep going", true), id: "u2" });
    yield* decide({ actions: [{ kind: "add", bubbleId, text: "Keep going" }] });
    assert.strictEqual((yield* Queue.take(sent)).text, "Keep going");
  }).pipe(Effect.scoped),
);

it.effect("a bubble whose turns can't be read is not shown as stopped until it is", () =>
  Effect.gen(function* () {
    const { session, decide, threadEvents } = yield* makeSession(undefined, undefined, undefined, {
      known: false,
      cancel: Effect.void,
    });
    const bubbleId = yield* started(session, decide);
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
    yield* session.stop;
    const { approval, status } = (yield* session.board).bubbles[0]!;
    assert.isUndefined(approval);
    assert.notStrictEqual(status, "Stopped");
    yield* finishes(session, threadEvents, "interrupted");
    assert.strictEqual((yield* session.board).bubbles[0]?.status, "Stopped");
  }).pipe(Effect.scoped),
);

it.effect("a step refused after Stop asks nobody until the bubble is back at work", () =>
  Effect.gen(function* () {
    const { session, decide, reads, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* session.stop;
    yield* Queue.takeAll(reads);
    assert.strictEqual(yield* mayStep(approvals), "refused");
    assert.strictEqual(yield* Queue.size(reads), 0);
    yield* session.hear({ ...said("keep going", true), id: "u2" });
    yield* decide({ actions: [{ kind: "add", bubbleId, text: "Keep going" }] });
    yield* Queue.takeAll(reads);
    assert.strictEqual(yield* mayStep(approvals), "refused");
    assert.strictEqual(yield* Queue.size(reads), 1);
  }).pipe(Effect.scoped),
);

it.effect("a step that failed was not done, so its approval is no old one", () =>
  Effect.gen(function* () {
    const { session, decide, sent, threadEvents, approvals } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* session.hear({ ...said("send it to Sam", true), id: "u2" });
    yield* decide(clearly(bubbleId, SEND_SAM.what, "send it to Sam"));
    yield* Queue.take(sent);
    assert.strictEqual(yield* mayStep(approvals), "approved");
    yield* approvals.undone({
      threadId: THREAD,
      action: "send",
      tool: "t3_messaging_send",
      input: {},
    });
    yield* finishes(session, threadEvents);
    yield* session.hear({ ...said("did that go out", true), id: "u3" });
    yield* decide(clearly(bubbleId, SEND_SAM.what, "send it to Sam"));
    assert.isDefined((yield* session.board).bubbles[0]?.approval?.approved);
    assert.strictEqual(yield* mayStep(approvals), "approved");
  }).pipe(Effect.scoped),
);

it.effect.each([undefined, "please send this to Sam", "send it to Sam"])(
  "a finished send is asked about until the user says it again, quoting %s",
  (words) =>
    Effect.gen(function* () {
      const { session, decide, sent, threadEvents, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      const again = clearly(bubbleId, SEND_SAM.what, words);
      yield* session.hear({ ...said("send it to Sam", true), id: "u2" });
      yield* decide(again);
      yield* Queue.take(sent);
      // The same words read once more are the same approval.
      yield* decide(again);
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      yield* finishes(session, threadEvents);
      yield* session.hear({ ...said("thanks", true), id: "u3" });
      yield* decide(again);
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      const { approval } = (yield* session.board).bubbles[0]!;
      assert.include(approval, SEND_SAM);
      assert.isUndefined(approval?.approved);
      yield* session.hear({ ...said("send it again", true), id: "u4" });
      yield* decide(clearly(bubbleId, SEND_SAM.what, "send it again"));
      assert.include((yield* Queue.take(sent)).text, "send (Sam): Running late");
      assert.strictEqual(yield* mayStep(approvals), "approved");
      yield* finishes(session, threadEvents);
      // With only new words to go on, there is no old yes to mistake for one.
      yield* TestClock.adjust("40 seconds");
      yield* session.hear({ ...said("and once more", true), id: "u5" });
      yield* decide(clearly(bubbleId, SEND_SAM.what, "send it to Sam"));
      assert.deepStrictEqual(yield* lateNews(decide, sent), []);
      yield* decide(clearly(bubbleId));
      assert.include((yield* Queue.take(sent)).text, "send (Sam): Running late");
    }).pipe(Effect.scoped),
);

it.effect.each(["send both", "yes"])(
  "an answer to one of two questions doesn't reach the other an answer later: %s",
  (words) =>
    Effect.gen(function* () {
      const { session, decide, bubbleId, say, sent } = yield* asking;
      const kim = { ...SEND_SAM, to: "Kim" };
      const both = [SEND_SAM, kim].flatMap((step) => [
        { kind: "approve", bubbleId, ...step } as const,
        { kind: "approved", bubbleId, via: "instruction", words } as const,
      ]);
      yield* decide({ actions: both.filter(({ kind }) => kind === "approve") });
      yield* say(words, true);
      yield* decide({ actions: both.slice(0, 2) });
      yield* decide({ actions: both });
      yield* TestClock.adjust("1 milli");
      const texts = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n");
      assert.include(texts, "send (Sam)");
      assert.notInclude(texts, "send (Kim)");
      const { approval } = (yield* session.board).bubbles[0]!;
      assert.include(approval, kim);
      assert.isUndefined(approval?.approved);
    }).pipe(Effect.scoped),
);

it.effect("one answer that names both recipients sends to both", () =>
  Effect.gen(function* () {
    const { decide, bubbleId, say, sent } = yield* asking;
    const kim = { ...SEND_SAM, to: "Kim" };
    yield* say("send both", true);
    yield* decide({
      actions: [SEND_SAM, kim].flatMap((step) => [
        { kind: "approve", bubbleId, ...step } as const,
        { kind: "approved", bubbleId, via: "instruction", words: "send both" } as const,
      ]),
    });
    yield* TestClock.adjust("1 milli");
    const texts = (yield* Queue.clear(sent)).map(({ text }) => text).join("\n");
    assert.include(texts, "send (Sam)");
    assert.include(texts, "send (Kim)");
  }).pipe(Effect.scoped),
);

/** As the real tool is called, which names a person by an id only. */
const TRY_SAM = { personId: "p-sam", text: "Running late" };
const TRY_KIM = { personId: "p-kim", text: "The budget is approved" };
const GOAL = "Open the production dashboard";

it.effect.each(["keep", "reply", "unreadable", "approve", "steer", "pop", "stop"] as const)(
  "a refused step waits on the board as a question, whatever the model answers: %s",
  (answer) =>
    Effect.gen(function* () {
      const { session, decide, events, reads, approvals } = yield* makeSession("conflict");
      const bubbleId = yield* started(session, decide);
      yield* Queue.takeAll(reads);
      const tries = (input: unknown) =>
        approvals.check({ threadId: THREAD, action: "send", tool: "t3_messaging_send", input });
      assert.strictEqual(yield* tries(TRY_SAM), "refused");
      assert.lengthOf(yield* Queue.takeAll(reads), 1);
      const asks = session.boards.pipe(
        Stream.filter(({ bubbles }) => bubbles[0]?.approval !== undefined),
        Stream.runHead,
      );
      if (answer === "keep") yield* decide({ actions: [{ kind: "keep" }] });
      if (answer === "reply")
        yield* decide({ actions: [{ kind: "reply", text: "It won't be sent until you say so." }] });
      if (answer === "unreadable") yield* Queue.offer(events, { kind: "undecided" });
      if (answer === "approve")
        yield* decide({ actions: [{ kind: "approve", bubbleId, ...SEND_SAM }] });
      if (answer === "steer")
        yield* decide({ actions: [{ kind: "steer", bubbleId, text: "Ask Kim instead" }] });
      if (answer === "pop") yield* decide({ actions: [{ kind: "pop", bubbleId }] });
      if (answer === "stop") yield* session.stop;
      if (answer === "unreadable") yield* asks;
      const { bubbles } = yield* session.board;
      if (answer === "steer" || answer === "pop" || answer === "stop") {
        assert.isUndefined(bubbles[0]?.approval);
        return;
      }
      const to = answer === "approve" ? "Sam" : GOAL;
      assert.deepInclude(bubbles[0]?.approval, { ...SEND_SAM, to, version: 1 });
      assert.isUndefined(bubbles[0]?.approval?.approved);
      assert.strictEqual(yield* tries(TRY_SAM), "refused");
    }).pipe(Effect.scoped),
);

it.effect(
  "a refused step the user said no to is not asked about again until there is new work",
  () =>
    Effect.gen(function* () {
      const { session, decide, approvals } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      const question = Effect.map(session.board, ({ bubbles }) => bubbles[0]?.approval);
      const keep = decide({ actions: [{ kind: "keep" }] });
      yield* mayStep(approvals);
      yield* keep;
      yield* approvals.declined((yield* question)!.id);
      yield* mayStep(approvals);
      yield* keep;
      assert.isUndefined(yield* question);
      yield* decide({ actions: [{ kind: "add", bubbleId, text: "Make it shorter" }] });
      yield* mayStep(approvals);
      yield* keep;
      assert.isDefined(yield* question);
    }).pipe(Effect.scoped),
);

/** A bubble that sends as the real tool does, with every step the board asks about. */
const sending = Effect.gen(function* () {
  const made = yield* makeSession();
  const { session, decide, approvals, sent } = made;
  const bubbleId = yield* started(session, decide);
  const tries = (input: unknown) =>
    approvals.check({ threadId: THREAD, action: "send", tool: "t3_messaging_send", input });
  const keep = decide({ actions: [{ kind: "keep" }] });
  const question = Effect.map(session.board, ({ bubbles }) => {
    const approval = bubbles[0]?.approval;
    return approval?.approved === undefined ? approval : undefined;
  });
  /** Says no to each question in turn. */
  const questions = Effect.gen(function* () {
    const all: Array<string> = [];
    for (let open = yield* question; open !== undefined; open = yield* question) {
      all.push(`${open.what} > ${open.to}`);
      yield* approvals.declined(open.id);
    }
    return all;
  });
  const told = TestClock.adjust("1 milli").pipe(
    Effect.andThen(Queue.clear(sent)),
    Effect.map((all) => all.map(({ text }) => text).join("\n")),
  );
  return { ...made, bubbleId, tries, keep, question, questions, told };
});
const FOR_KIM = { action: "send", what: "The budget is approved", to: "Kim" } as const;

it.effect.each(["no yes", "being heard", "before the card", "same answer"] as const)(
  "a yes to one refused message approves no other that the model asks about: %s",
  (yes) =>
    Effect.gen(function* () {
      const { session, decide, tries, keep, questions, told, bubbleId, question, approvals } =
        yield* sending;
      yield* tries(TRY_SAM);
      yield* keep;
      const shown = yield* question;
      yield* approvals.shown(shown!.id, 1);
      const forKim = { kind: "approve", bubbleId, ...FOR_KIM } as const;
      const yesTo = { kind: "approved", bubbleId, via: "spoken-yes", words: "yes" } as const;
      if (yes !== "no yes") {
        yield* TestClock.adjust("1 second");
        yield* session.hear({ ...said("yes", yes !== "being heard"), id: "u2" });
      }
      if (yes === "being heard") {
        yield* decide({ actions: [yesTo] });
        yield* decide({ actions: [forKim, yesTo] });
        yield* session.hear({ ...said("yes", true), id: "u2" });
      }
      if (yes === "before the card") {
        yield* decide({ actions: [forKim] });
        yield* decide({ actions: [yesTo] });
      }
      if (yes === "same answer") yield* decide({ actions: [forKim, yesTo] });
      if (yes === "no yes") {
        yield* decide({ actions: [forKim] });
        assert.deepEqual(yield* questions, [
          `Running late > ${GOAL}`,
          "The budget is approved > Kim",
        ]);
        return;
      }
      assert.strictEqual(yield* told, `[Approved by the user] send (${GOAL}): Running late`);
      assert.deepEqual(yield* questions, ["The budget is approved > Kim"]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["neither", TRY_KIM, undefined, [`Running late > ${GOAL}`, `The budget is approved > ${GOAL}`]],
  ["only Kim", TRY_KIM, FOR_KIM, ["The budget is approved > Kim", `Running late > ${GOAL}`]],
  [
    "neither, and both say the same",
    { ...TRY_KIM, text: "Running late" },
    undefined,
    [`Running late > ${GOAL}`, `Running late > ${GOAL}`],
  ],
] as const)(
  "two refused messages are two questions when the model asks about %s",
  ([, forKim, asks, expected]) =>
    Effect.gen(function* () {
      const { decide, tries, questions, bubbleId } = yield* sending;
      yield* tries(TRY_SAM);
      yield* tries(forKim);
      yield* decide({
        actions: [asks === undefined ? { kind: "keep" } : { kind: "approve", bubbleId, ...asks }],
      });
      assert.deepEqual(yield* questions, [...expected]);
    }).pipe(Effect.scoped),
);

it.effect("a message refused beside an open question is asked about, also after a no to that", () =>
  Effect.gen(function* () {
    const { approvals, tries, keep, question, questions } = yield* sending;
    yield* tries(TRY_SAM);
    yield* keep;
    yield* tries(TRY_KIM);
    yield* keep;
    assert.deepEqual(yield* questions, [
      `Running late > ${GOAL}`,
      `The budget is approved > ${GOAL}`,
    ]);
    // Neither comes back, but a third one does.
    yield* tries(TRY_SAM);
    yield* tries(TRY_KIM);
    yield* tries({ ...TRY_SAM, personId: "p-alex" });
    yield* keep;
    const third = yield* question;
    assert.strictEqual(third?.what, "Running late");
    yield* approvals.declined(third!.id);
    assert.isUndefined(yield* question);
  }).pipe(Effect.scoped),
);

it.effect("the model's words for a refused message take over its question, and no other's", () =>
  Effect.gen(function* () {
    const { decide, tries, keep, question, questions, bubbleId } = yield* sending;
    const words = { action: "send", what: 'the message "Running late"', to: "Sam" } as const;
    yield* tries(TRY_SAM);
    yield* keep;
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...words }] });
    assert.deepInclude(yield* question, { ...words, version: 2 });
    // Kim gets the same text, so the model's words could be for either.
    yield* tries({ ...TRY_KIM, text: "Running late" });
    yield* decide({ actions: [{ kind: "approve", bubbleId, ...words, to: "Kim" }] });
    assert.deepEqual(yield* questions, [
      'the message "Running late" > Sam',
      'the message "Running late" > Kim',
    ]);
  }).pipe(Effect.scoped),
);

const LONG_FOR_SAM = {
  ...TRY_SAM,
  text: "Hey Sam, I'm running about ten minutes late, sorry about that!",
};

it.effect.each(
  ["Running late", "a text that you're running ten minutes late"].flatMap((what) =>
    (["asks after it was refused", "asked before", "approves it"] as const).map(
      (how) => [what, how] as const,
    ),
  ),
)("a refused message that the model words as %s is asked about once: it %s", ([what, how]) =>
  Effect.gen(function* () {
    const { session, decide, tries, keep, questions, bubbleId } = yield* sending;
    const own = { kind: "approve", bubbleId, action: "send", what, to: "Sam" } as const;
    if (how === "asked before") yield* decide({ actions: [own] });
    yield* tries(LONG_FOR_SAM);
    if (how === "asked before") yield* keep;
    if (how === "asks after it was refused") yield* decide({ actions: [own] });
    if (how === "approves it") {
      yield* session.hear({ ...said("text Sam I'm late", true), id: "u2" });
      const words = "text Sam I'm late";
      yield* decide({
        actions: [own, { kind: "approved", bubbleId, via: "instruction", words }],
      });
    }
    // Kim's message is still one of its own.
    if (how !== "approves it") yield* tries(TRY_KIM);
    yield* keep;
    assert.deepEqual(
      yield* questions,
      how === "approves it" ? [] : [`${what} > Sam`, `The budget is approved > ${GOAL}`],
    );
    assert.strictEqual(yield* tries(LONG_FOR_SAM), how === "approves it" ? "approved" : "refused");
  }).pipe(Effect.scoped),
);

it.effect("a call that goes out leaves no question about itself", () =>
  Effect.gen(function* () {
    const { session, decide, tries, keep, question, bubbleId } = yield* sending;
    yield* tries(TRY_SAM);
    yield* keep;
    // In words that don't show it is the same message.
    const own = { action: "send", what: "a note about the delay", to: "Sam" } as const;
    yield* session.hear({ ...said("send it to Sam", true), id: "u2" });
    yield* decide({
      actions: [
        { kind: "approve", bubbleId, ...own },
        { kind: "approved", bubbleId, via: "instruction", words: "send it to Sam" },
      ],
    });
    assert.isDefined(yield* question);
    assert.strictEqual(yield* tries(TRY_SAM), "approved");
    assert.isUndefined(yield* question);
  }).pipe(Effect.scoped),
);

it.effect("a correction through the slip is new work, so its refused step is asked about", () =>
  Effect.gen(function* () {
    const { session, decide, approvals, threadEvents } = yield* makeSession();
    const slip = (target: string) => ({ action: "text", target, status: "Writing" });
    yield* session.hear(said("text Sam"));
    yield* decide({ actions: [], slip: slip("Sam") });
    yield* session.boards.pipe(
      Stream.filter(({ bubbles }) => bubbles[0]?.threadId === THREAD),
      Stream.runHead,
    );
    const question = Effect.map(session.board, ({ bubbles }) => bubbles[0]?.approval);
    const tries = approvals.check({
      threadId: THREAD,
      action: "send",
      tool: "t3_messaging_send",
      input: TRY_SAM,
    });
    const keep = decide({ actions: [{ kind: "keep" }], slip: slip("Sam") });
    yield* tries;
    yield* keep;
    yield* approvals.declined((yield* question)!.id);
    yield* tries;
    yield* keep;
    assert.isUndefined(yield* question);
    yield* Queue.offer(threadEvents, { kind: "stepped", threadId: THREAD });
    yield* TestClock.adjust("1 milli");
    // The bubble is on its way with Sam's message once more as the user corrects it.
    yield* tries;
    yield* session.hear(said("text Sam, no, Kim"));
    yield* decide({ actions: [], slip: slip("Kim") });
    assert.isUndefined(yield* question);
    assert.lengthOf((yield* session.board).bubbles, 1);
    yield* tries;
    yield* decide({ actions: [{ kind: "keep" }], slip: slip("Kim") });
    assert.deepInclude(yield* question, { what: "Running late", to: "text Kim" });
  }).pipe(Effect.scoped),
);
