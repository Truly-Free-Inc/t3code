import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as TandemBubbles from "./TandemBubbles.ts";
import { askText } from "./TandemRules.ts";
import * as TandemSession from "./TandemSession.ts";
import * as TandemSessionPill from "./TandemSessionPill.ts";
import {
  attachCards,
  makeSession,
  onThread,
  PILL_THREAD,
  said,
  started,
  THREAD,
  withPill,
} from "./TandemSession.testkit.ts";

it.effect("only other active bubbles share their current work with a new launch", () =>
  Effect.gen(function* () {
    const { session, decide, launches, threadEvents, packet } = yield* makeSession();
    yield* started(session, decide);
    assert.notProperty(yield* Queue.take(launches), "peers");
    yield* Queue.offer(threadEvents, {
      kind: "activity",
      threadId: THREAD,
      activity: "looking at screen",
    });
    yield* session.boards.pipe(
      Stream.filter(({ bubbles }) => bubbles[0]?.activity === "looking at screen"),
      Stream.runHead,
    );
    yield* session.hear(said("also check mail", true));
    assert.include(askText((yield* packet)!), "doing: looking at screen");
    yield* decide({ actions: [{ kind: "start", goal: "Check mail" }] });
    assert.deepStrictEqual((yield* Queue.take(launches)).peers, [
      "b1 (preparing): Open the production dashboard | doing: looking at screen",
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "routes current reader clicks to their bubble and starts a follow-up after it closes",
  () =>
    Effect.gen(function* () {
      const { session, decide, sent, launches } = yield* makeSession();
      const events = yield* Queue.unbounded<{
        event: "reader-action";
        cardId: string;
        action: string;
      }>();
      const cards = yield* attachCards(session, { events: Stream.fromQueue(events) });
      const bubbleId = yield* started(session, decide);
      yield* Queue.take(launches);
      yield* cards.reader(
        { id: "weather", title: "Forecast", text: "47°F", html: "<button>More</button>" },
        THREAD,
      );
      const click = (cardId: string, action: string) =>
        Queue.offer(events, { event: "reader-action", cardId, action });
      yield* click("stale", "Wrong");
      yield* click("weather", "Tomorrow");
      const delivered = yield* Queue.take(sent);
      assert.include(delivered.text, "Tomorrow");
      assert.isFalse(delivered.restart);
      yield* session.pop(bubbleId);
      yield* click("weather", "Weekend");
      const next = yield* Queue.take(launches);
      assert.include(next.goal, "Forecast");
      assert.include(next.goal, "Weekend");
    }).pipe(Effect.scoped),
);

it.effect("gives the fallback current cards and carries out its targeted clear", () =>
  Effect.gen(function* () {
    const { session, decide, packet } = yield* makeSession();
    const cards = yield* attachCards(session);
    yield* cards.answer("Ready", undefined);
    yield* cards.notice("Saved");
    yield* session.hear(said("dismiss the notice", true));
    const answer = { id: "answer:session", kind: "answer", text: "Ready" } as const;
    assert.deepStrictEqual((yield* packet)?.cards, [
      answer,
      { id: "notice", kind: "notice", text: "Saved" },
    ]);
    yield* decide({ actions: [{ kind: "clear_cards", cardIds: ["notice"] }] });
    assert.deepStrictEqual(yield* cards.visible, [answer]);
  }).pipe(Effect.scoped),
);

it.effect.each([{}, { cardIds: [] }])(
  "clears ink alone through the fallback with %o",
  (selection) =>
    Effect.gen(function* () {
      const { session, decide, packet } = yield* makeSession();
      const cleared = yield* Queue.unbounded<void>();
      const cards = yield* attachCards(session, {
        events: Stream.make({ event: "ink-visibility", visible: true }),
        clearInk: Queue.offer(cleared, undefined).pipe(Effect.asVoid),
      });
      yield* Effect.yieldNow;
      yield* session.hear(said("clear the screen", true));
      assert.deepStrictEqual((yield* packet)?.cards, [
        { id: "desktop-ink", kind: "notice", text: "Desktop highlights and annotations" },
      ]);
      yield* decide({ actions: [{ kind: "clear_cards", ...selection }] });
      yield* Queue.take(cleared);
      assert.deepStrictEqual(yield* cards.visible, []);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { choice: "addition" as const, restart: false },
  { choice: "conflict" as const, restart: true },
  { choice: undefined, restart: true },
])(
  "restarts a bubble unless the decision engine calls the words an addition: $choice",
  ({ choice, restart }) =>
    Effect.gen(function* () {
      const { session, decide, sent } = yield* makeSession(choice);
      const bubbleId = yield* started(session, decide);
      yield* decide({ actions: [{ kind: "steer", bubbleId, text: "The staging one." }] });
      assert.strictEqual((yield* Queue.take(sent)).restart, restart);
    }).pipe(Effect.scoped),
);

it.effect("hands a finished request to the pill's thread when the model fails", () =>
  Effect.gen(function* () {
    const { session, events } = yield* makeSession();
    const output = yield* session.outputs.pipe(
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* session.hear(said("summarize my unread email", true));
    yield* Queue.offer(events, { kind: "failed", reason: "slow" });
    assert.deepStrictEqual(
      yield* Fiber.join(output),
      Option.some<TandemSession.SessionOutput>({
        kind: "last-resort",
        text: "summarize my unread email",
      }),
    );
    assert.isFalse(yield* session.hear({ ...said("and the calendar"), id: "u2" }));
    yield* session.opened;
    assert.isTrue(yield* session.hear({ ...said("and the calendar"), id: "u2" }));
  }).pipe(Effect.scoped),
);

it.effect(
  "takes the next request itself once a model is there, without the pill opening again",
  () =>
    Effect.gen(function* () {
      const { session, events, recovered, reads } = yield* makeSession();
      const output = yield* session.outputs.pipe(
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* session.hear(said("summarize my unread email", true));
      yield* Queue.offer(events, { kind: "failed", reason: "no model" });
      yield* Fiber.join(output);
      yield* Queue.takeAll(reads);
      assert.isFalse(yield* session.hear({ ...said("and the calendar"), draft: true, id: "u2" }));
      yield* Ref.set(recovered, true);
      // The thread already works on the start of this one.
      assert.isFalse(
        yield* session.hear({ ...said("and the calendar for Friday", true), id: "u2" }),
      );
      assert.isTrue(yield* session.hear({ ...said("open the report"), id: "u3" }));
      assert.strictEqual((yield* session.board).path, "fallback");
      assert.deepStrictEqual(yield* Queue.takeAll(reads), ["|open the report"]);
    }).pipe(Effect.scoped),
);

it.effect("gives the pill's thread no request a second time when the helper sends it again", () =>
  Effect.gen(function* () {
    const { session, events } = yield* makeSession();
    const output = yield* session.outputs.pipe(
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    const request = { ...said("summarize my unread email", true), rev: 3 };
    yield* session.hear(request);
    yield* Queue.offer(events, { kind: "failed", reason: "slow" });
    assert.isTrue(Option.isSome(yield* Fiber.join(output)));
    assert.isTrue(yield* session.hear(request));
    // The thread sorts out the versions of what it is given itself.
    const next = { ...said("and the calendar", true), id: "u2", rev: 1 };
    assert.isFalse(yield* session.hear(next));
    assert.isFalse(yield* session.hear(next));
  }).pipe(Effect.scoped),
);

it.effect("leaves a request the thread has part of, or all of, with the thread", () =>
  Effect.gen(function* () {
    const { session, free, says, types, reads } = yield* onThread;
    assert.isFalse(yield* says("u1", "summarize my email"));
    assert.isFalse(yield* says("u2", "delete the old", false));
    yield* Ref.set(free, true);
    assert.isTrue(yield* types("open the calendar"));
    assert.strictEqual((yield* session.board).path, "fallback");
    // The helper sends this one again until it hears that it arrived.
    assert.isFalse(yield* says("u1", "summarize my email"));
    assert.isFalse(yield* says("u2", "delete the old rep", false));
    assert.isFalse(yield* says("u2", "delete the old report"));
    assert.deepStrictEqual(yield* Queue.takeAll(reads), ["open the calendar|"]);
  }).pipe(Effect.scoped),
);

it.effect("leaves the thread only once it has no turn at work and asks nothing", () =>
  Effect.gen(function* () {
    const { session, pill, free, recovered, says } = yield* onThread;
    assert.isFalse(yield* says("u1", "also add the totals"));
    // Opening the pill tries the model again, whatever it failed on.
    yield* Ref.set(recovered, false);
    yield* pill.take({ kind: "opened" });
    assert.isFalse(yield* says("u2", "yes"));
    assert.strictEqual((yield* session.board).path, "thread");
    yield* Ref.set(free, true);
    assert.isTrue(yield* says("u3", "open the report"));
    assert.strictEqual((yield* session.board).path, "fallback");
  }).pipe(Effect.scoped),
);

it.effect("takes every typed request on its own, whatever the thread was given before", () =>
  Effect.gen(function* () {
    const { free, types, reads } = yield* onThread;
    assert.isFalse(yield* types("summarize my email"));
    yield* Ref.set(free, true);
    // None of these interrupts, so the helper counts them all as one generation.
    assert.isTrue(yield* types("open the calendar"));
    assert.isTrue(yield* types("check Stripe"));
    assert.deepStrictEqual(yield* Queue.takeAll(reads), [
      "open the calendar|",
      "open the calendar check Stripe|",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("knows what a yes answers that the thread asked for before the pill left it", () =>
  Effect.gen(function* () {
    const { session, free, says, packet, decide, launches } = yield* onThread;
    assert.isFalse(yield* says("u1", "mail the notes to Kim"));
    yield* session.reported(PILL_THREAD, "On it.");
    const answer = "The notes are ready. Send them to Kim?";
    yield* session.told(answer, false);
    yield* session.reported(PILL_THREAD, answer);
    // The helper sends it again until it hears that it arrived.
    assert.isFalse(yield* says("u1", "mail the notes to Kim"));
    // Some other thread that spoke is not who the user talked to.
    yield* session.reported(ThreadId.make("thread:other"), "The build passed.");
    yield* Ref.set(free, true);
    assert.isTrue(yield* says("u2", "yes"));
    const asked = yield* packet;
    assert.strictEqual(asked?.settled, "yes");
    assert.deepStrictEqual(
      asked?.thread?.map(({ by, text }) => [by, text]),
      [
        ["user", "mail the notes to Kim"],
        ["tandem", "On it."],
        ["tandem", answer],
      ],
    );
    const clear = { action: "send", what: "the notes", to: "Kim", words: "yes" } as const;
    yield* decide({ actions: [{ kind: "start", goal: "Send the notes to Kim", clear }] });
    assert.include((yield* Queue.take(launches)).approved, "send (Kim): the notes");
    // Decided on, so it is not brought up again.
    yield* says("u3", "and what's the weather");
    assert.deepStrictEqual((yield* packet)?.thread, []);
  }).pipe(Effect.scoped),
);

it.effect.each([
  "no reply",
  "words after the reply",
  "a stop after the reply",
  "a yes from before the reply",
] as const)("asks before a step for a yes with %s", (one) =>
  Effect.gen(function* () {
    const { session, free, says, decide, launches } = yield* onThread;
    const reply = session.told("The notes are ready. Send them to Kim?", false);
    assert.isFalse(yield* says("u1", "mail the notes to Kim"));
    if (one.endsWith("after the reply")) yield* reply;
    yield* TestClock.adjust("1 second");
    yield* Ref.set(free, true);
    if (one === "words after the reply") yield* says("u2", "what's the weather");
    if (one === "a stop after the reply") yield* session.stop;
    yield* TestClock.adjust("1 second");
    yield* says("u3", "yes");
    yield* TestClock.adjust("1 second");
    if (one === "a yes from before the reply") yield* reply;
    const clear = { action: "send", what: "the notes", to: "Kim", words: "yes" } as const;
    yield* decide({ actions: [{ kind: "start", goal: "Send the notes to Kim", clear }] });
    assert.isUndefined((yield* Queue.take(launches)).approved);
    const { approval } = (yield* session.board).bubbles[0]!;
    assert.isTrue(approval?.what === "the notes" && approval.approved === undefined);
  }).pipe(Effect.scoped),
);

it.effect("tells the thread what bubbles already did from words it gets whole", () =>
  Effect.gen(function* () {
    const { session, pill, utterance, fails, decide } = yield* withPill;
    const passesOn = Effect.fnUntraced(function* (id: string, text: string) {
      const event = utterance(id, text);
      assert.isFalse(yield* pill.take(event));
      const passed = yield* pill.passOn(event);
      return "sessionNote" in passed ? passed.sessionNote : undefined;
    });
    yield* session.hear({ ...said("open the calendar", true), id: "u0" });
    yield* decide({ actions: [{ kind: "start", goal: "Open the calendar" }] });
    yield* session.hear({ ...said("send the notes to Kim and"), id: "u1" });
    const clear = {
      action: "send",
      what: "the notes",
      to: "Kim",
      words: "send the notes to Kim",
    } as const;
    yield* decide({
      actions: [
        { kind: "start", goal: "Send the notes to Kim", clear },
        { kind: "start", goal: "Check Stripe" },
      ],
    });
    yield* session.boards.pipe(
      Stream.filter(({ bubbles }) => bubbles.every(({ threadId }) => threadId !== null)),
      Stream.runHead,
    );
    // The board lets go of one, and what it did still counts.
    const [, sending] = (yield* session.board).bubbles;
    yield* decide({ actions: [{ kind: "pop", bubbleId: sending!.id, why: "Done." }] });
    yield* fails;
    const already = yield* passesOn("u1", "send the notes to Kim and check Stripe");
    assert.include(already, "Send the notes to Kim");
    assert.include(already, "Check Stripe");
    assert.notInclude(already, "Open the calendar");
    assert.isUndefined(yield* passesOn("u2", "what's the weather"));
  }).pipe(Effect.scoped),
);

const lastResort = (session: TandemSession.TandemSession["Service"]) =>
  session.outputs.pipe(
    Stream.filter((output) => output.kind === "last-resort"),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    Effect.forkChild({ startImmediately: true }),
  );

it.effect("hands the thread every finished request that nobody decided on", () =>
  Effect.gen(function* () {
    const { session, decide, events } = yield* makeSession();
    const output = yield* lastResort(session);
    const hears = (id: string, text: string, final = true) =>
      session.hear({ ...said(text, final), id });
    yield* hears("u1", "open the calendar");
    yield* decide({ actions: [{ kind: "keep" }] });
    yield* hears("u2", "summarize my email");
    // Its answer could not be read, so it is asked about once more, along with what follows.
    yield* Queue.offer(events, { kind: "undecided" });
    yield* Effect.yieldNow;
    yield* hears("u3", "what's the weather");
    yield* session.hear({ id: "typed:1", text: "check\nStripe", final: true, typed: true });
    // This one reaches the thread by itself once it is finished.
    yield* hears("u4", "and also", false);
    yield* Queue.offer(events, { kind: "failed", reason: "slow" });
    assert.strictEqual(
      (yield* Fiber.join(output))?.text,
      "summarize my email\n\nwhat's the weather\n\ncheck\nStripe",
    );
  }).pipe(Effect.scoped),
);

it.effect("starts a bubble with what was on screen for this request, and says how old it is", () =>
  Effect.gen(function* () {
    const { session, pill, decide, launches, free } = yield* onThread;
    yield* Ref.set(free, true);
    const start = (goal: string) => decide({ actions: [{ kind: "start", goal }] });
    yield* pill.take({ kind: "transcript", id: "u1", text: "send this to Kim" });
    yield* TestClock.adjust("3 seconds");
    yield* start("Send the notes to Kim");
    assert.deepStrictEqual((yield* Queue.take(launches)).screen, {
      summary: "Front app: Notes",
      secondsAgo: 3,
    });
    // The helper is busy with a batch, so nothing was read for this one yet.
    yield* session.hear({ ...said("and check Stripe", true), id: "u2" });
    yield* start("Check Stripe");
    assert.isUndefined((yield* Queue.take(launches)).screen);
  }).pipe(Effect.scoped),
);

it.effect("asks once more when an utterance ends on words the model saw as tentative", () =>
  Effect.gen(function* () {
    const { session, reads } = yield* makeSession();
    yield* session.hear(said("never mind"));
    yield* session.hear(said("never mind", true));
    yield* session.hear(said("never mind", true));
    assert.deepStrictEqual(yield* Queue.takeAll(reads), ["|never mind", "never mind|"]);
  }).pipe(Effect.scoped),
);

it.effect("keeps a bubble that changed code as a normal thread the session no longer ends", () =>
  Effect.gen(function* () {
    const { session, decide, threadEvents, logged } = yield* makeSession();
    const bubbleId = yield* started(session, decide);
    yield* Queue.offer(threadEvents, { kind: "changed-code", threadId: THREAD });
    assert.deepInclude(yield* Queue.take(logged), {
      bubbleId,
      threadId: THREAD,
      goal: "Open the production dashboard",
      outcome: { kind: "promoted" },
    });
    assert.deepInclude((yield* session.board).bubbles[0], { state: "promoted", threadId: THREAD });
    assert.deepStrictEqual(yield* session.workingThreads, []);
  }).pipe(Effect.scoped),
);

it.effect("leaves a bubble's own scratch files out of what makes it lasting work", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const outside = (
      fileName: string,
      ...changes: ReadonlyArray<{ path: string; oldPath?: string }>
    ) =>
      TandemBubbles.editsOutside(
        path,
        { fileName, changes: changes.map((change) => ({ operation: "update", ...change })) },
        ["/hub/scratch"],
      );
    assert.isFalse(outside("/hub/scratch/notes.md"));
    assert.isFalse(outside("2026-12-29-notes/draft.md"));
    assert.isTrue(outside("/hub/scratch-app/index.ts"));
    assert.isTrue(outside("../app/index.ts"));
    assert.isTrue(outside("notes.md", { path: "notes.md" }, { path: "/code/app/index.ts" }));
    assert.isTrue(outside("notes.md", { path: "notes.md", oldPath: "/code/app/notes.md" }));
  }).pipe(Effect.provide(Path.layer)),
);

it.effect("asks nothing about Tandem's own voice, and hears the user talk over it", () =>
  Effect.gen(function* () {
    const { session, reads, events } = yield* makeSession();
    const output = yield* session.outputs.pipe(
      Stream.filter(({ kind }) => kind === "last-resort"),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* session.told("Sam wrote back, he is not free on Friday.", true);
    // "not" would otherwise cut off the answer on its way.
    yield* session.hear(said("Sam wrote back"));
    yield* session.hear(said("Sam wrote back he is not"));
    assert.deepStrictEqual(
      yield* Queue.takeAll(reads).pipe(Effect.timeoutOption(0)),
      Option.none(),
    );
    yield* session.hear(said("Sam wrote back he is not try Monday", true));
    assert.deepStrictEqual(yield* Queue.takeAll(reads), ["Sam wrote back he is not try Monday|"]);
    // An echo is never handed to the pill's thread either, before or after the model fails.
    yield* session.told("The refund went out this morning.", true);
    yield* session.hear({ ...said("the refund went out", true), id: "u2" });
    yield* Queue.offer(events, { kind: "failed", reason: "slow" });
    assert.deepStrictEqual(
      yield* Fiber.join(output),
      Option.some<TandemSession.SessionOutput>({
        kind: "last-resort",
        text: "Sam wrote back he is not try Monday",
      }),
    );
    assert.isTrue(yield* session.hear({ ...said("the refund went out", true), id: "u3" }));
    assert.isFalse(yield* session.hear({ ...said("the refund went out stop"), id: "u4" }));
  }).pipe(Effect.scoped),
);

it.effect.each([{ aloud: true }, { aloud: false }])(
  "asks about a yes to an open question after a statement, once, aloud: $aloud",
  ({ aloud }) =>
    Effect.gen(function* () {
      const { session, decide, reads } = yield* makeSession();
      const yes = Effect.fnUntraced(function* (id: string) {
        yield* TestClock.adjust("20 seconds");
        yield* session.hear({ ...said("yes", true), id });
        return yield* Queue.takeAll(reads).pipe(Effect.timeoutOption(0));
      });
      yield* session.told("Shall I send it to Sam now?", aloud);
      yield* session.told("The garden plan is ready.", aloud);
      assert.strictEqual(Option.getOrThrow(yield* yes("u1")).length, 1);
      yield* decide({ actions: [{ kind: "start", goal: "Send it to Sam" }] });
      yield* session.told("On it.", aloud);
      assert.deepStrictEqual(yield* yes("u2"), Option.none());
      // Stop closes a question too.
      yield* session.told("And to Kim?", aloud);
      yield* session.stop;
      assert.deepStrictEqual(yield* yes("u3"), Option.none());
    }).pipe(Effect.scoped),
);

it.effect("still asks again at the end of a request whose last words were not worth an ask", () =>
  Effect.gen(function* () {
    const { session, reads } = yield* makeSession();
    yield* session.hear(said("open the report"));
    yield* session.hear(said("open the report um"));
    yield* session.hear(said("open the report um", true));
    assert.deepStrictEqual(yield* Queue.takeAll(reads), [
      "|open the report",
      "open the report um|",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("takes no words while asleep, until the source hears the user call it back", () =>
  Effect.gen(function* () {
    const { session, decide, events, reads } = yield* makeSession();
    const outputs = yield* session.outputs.pipe(
      Stream.filter(({ kind }) => kind === "listen"),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* decide({ actions: [{ kind: "listen", state: "sleeping" }] });
    assert.isTrue(yield* session.hear(said("tell mom I'll call later", true)));
    yield* Queue.offer(events, { kind: "wake" });
    assert.deepStrictEqual(yield* Fiber.join(outputs), [
      { kind: "listen", state: "sleeping" },
      { kind: "listen", state: "listening" },
    ]);
    yield* session.hear({ ...said("open the dashboard"), id: "u2" });
    assert.deepStrictEqual(yield* Queue.takeAll(reads), ["|open the dashboard"]);
  }).pipe(Effect.scoped),
);

it.effect("stays awake when an answer from before the user woke it says to sleep", () =>
  Effect.gen(function* () {
    const { session, decide, asksAgain, reads } = yield* makeSession();
    const sleep = decide({ actions: [{ kind: "listen", state: "sleeping" }] });
    yield* session.hear(said("go to sleep", true));
    yield* sleep;
    yield* asksAgain;
    yield* session.listens("listening");
    yield* sleep;
    assert.strictEqual((yield* session.board).listening, "listening");
    yield* Queue.takeAll(reads);
    yield* session.hear({ ...said("open the dashboard"), id: "u2" });
    assert.lengthOf(yield* Queue.takeAll(reads), 1);

    // Asked since, so it is about what they say now.
    yield* sleep;
    assert.strictEqual((yield* session.board).listening, "sleeping");
  }).pipe(Effect.scoped),
);

it.effect("has the pill sleep, wake or go off at once, and turns no microphone on", () =>
  Effect.gen(function* () {
    const { session, decide } = yield* makeSession();
    const told = yield* Queue.unbounded<string>();
    const tell = (line: string) => Queue.offer(told, line).pipe(Effect.asVoid);
    const pill = yield* TandemSessionPill.make({
      show: () => Effect.void,
      // A batch is running, so everything that waits for the helper's answer waits for its end.
      reply: () => Effect.never,
      listen: () => Effect.never,
      mood: () => Effect.never,
      screen: Effect.never,
      watch: Effect.never,
      reached: () => Effect.never,
      toThread: () => Effect.void,
      call: { send: (line) => tell(JSON.stringify(line)), gone: Stream.never },
    }).pipe(Effect.provideService(TandemSession.TandemSession, session));

    yield* Effect.yieldNow;

    yield* pill!.take({ kind: "listening", state: "off" });
    // Decided on words from before the user closed the microphone.
    yield* decide({ actions: [{ kind: "listen", state: "listening" }] });
    assert.strictEqual((yield* session.board).listening, "off");
    yield* pill!.take({ kind: "listening", state: "listening" });
    yield* decide({ actions: [{ kind: "listen", state: "sleeping" }] });
    assert.strictEqual(yield* Queue.take(told), '{"microphone":"sleeping"}');
    assert.isTrue(Option.isNone(yield* Queue.poll(told)));
    yield* pill!.take({ kind: "listening", state: "listening" });
    assert.strictEqual((yield* session.board).listening, "listening");

    yield* decide({
      actions: [
        { kind: "reply", text: "Turning off." },
        { kind: "listen", state: "off" },
      ],
    });
    assert.strictEqual(yield* Queue.take(told), '{"microphone":"off"}');
    yield* pill!.take({ kind: "listening", state: "listening" });
    assert.isFalse(yield* pill!.listen("off"));
    assert.strictEqual(yield* Queue.take(told), '{"microphone":"off"}');
  }).pipe(Effect.scoped),
);

it.effect("goes on hearing while the helper answers nothing, as during a batch", () =>
  Effect.gen(function* () {
    const { session, reads } = yield* makeSession();
    const pill = yield* TandemSessionPill.make({
      show: () => Effect.never,
      reply: () => Effect.void,
      listen: Effect.succeed,
      mood: () => Effect.never,
      screen: Effect.never,
      watch: Effect.never,
      reached: () => Effect.never,
      toThread: () => Effect.void,
    }).pipe(Effect.provideService(TandemSession.TandemSession, session));
    const utterance = (id: string, text: string) =>
      pill!.take({
        kind: "utterance",
        id,
        rev: 1,
        final: true,
        continuation: false,
        text,
        generation: 1,
      });
    yield* pill!.take({ kind: "opened" }).pipe(
      Effect.tap((taken) => Effect.sync(() => assert.isTrue(taken))),
      Effect.andThen(utterance("u1", "open the dashboard")),
      Effect.andThen(pill!.take({ kind: "prompt", text: "and the calendar", generation: 2 })),
      Effect.andThen(utterance("u2", "and the report")),
    );
    assert.lengthOf(yield* Queue.takeAll(reads), 3);
  }).pipe(Effect.scoped),
);

/** What the session answers the user itself, in order. */
const repliesOf = Effect.fnUntraced(function* (session: TandemSession.TandemSession["Service"]) {
  const replies = yield* Queue.unbounded<string>();
  yield* session.outputs.pipe(
    Stream.runForEach((output) =>
      output.kind === "reply" ? Queue.offer(replies, output.text) : Effect.void,
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return Effect.gen(function* () {
    yield* TestClock.adjust("1 milli");
    return (yield* Queue.size(replies)) === 0 ? [] : yield* Queue.takeAll(replies);
  });
});
const reply = (text: string) => ({
  actions: [{ kind: "reply" as const, text }],
});

it.effect("one reply for the same words, however often they are asked about", () =>
  Effect.gen(function* () {
    const { session, decide, reads, packet } = yield* makeSession();
    const replies = yield* repliesOf(session);
    yield* session.hear(said("what is seventeen times three"));
    yield* decide(reply("It is 51."));
    yield* Queue.clear(reads);
    // Asked again, as the model may have waited for these words to settle.
    yield* session.hear(said("what is seventeen times three", true));
    assert.strictEqual(yield* Queue.take(reads), "what is seventeen times three|");
    yield* decide(reply("That is 51."));
    assert.deepStrictEqual(yield* replies, ["It is 51."]);
    // More words may ask for nothing new, which is the model's to judge.
    assert.strictEqual((yield* packet)?.replied, "It is 51.");
    yield* TestClock.adjust("31 seconds");
    yield* session.hear({ ...said("and what is that again", true), id: "u2" });
    assert.isUndefined((yield* packet)?.replied);
    yield* decide(reply("51."));
    assert.deepStrictEqual(yield* replies, ["51."]);
  }).pipe(Effect.scoped),
);

it.effect("a model that waited, or has news, replies on words it was asked about before", () =>
  Effect.gen(function* () {
    const { session, decide } = yield* makeSession();
    const replies = yield* repliesOf(session);
    const id = yield* started(session, decide);
    yield* session.hear({ ...said("how is it going"), id: "u2" });
    yield* decide({ actions: [{ kind: "keep" }] });
    yield* session.hear({ ...said("how is it going", true), id: "u2" });
    yield* decide(reply("Still loading."));
    assert.deepStrictEqual(yield* replies, ["Still loading."]);
    yield* session.reported(THREAD, "The dashboard is open.");
    yield* decide(reply(`${id} is ready.`));
    assert.deepStrictEqual(yield* replies, [`${id} is ready.`]);
  }).pipe(Effect.scoped),
);

it.effect.each([{ asked: "before" }, { asked: "while" }] as const)(
  "a reply gives way to a bubble that began to speak $asked it was asked for",
  ({ asked }) =>
    Effect.gen(function* () {
      const { session, decide, packet } = yield* makeSession();
      const replies = yield* repliesOf(session);
      yield* started(session, decide);
      const asks = session.hear({ ...said("is the dashboard open", true), id: "u2" });
      const text = "The dashboard is open.";
      if (asked === "before") yield* asks;
      yield* session.telling!(THREAD, text);
      if (asked === "while") yield* asks;
      if (asked === "before") yield* session.reported(THREAD, text);
      yield* decide(reply("Yes, it is open."));
      assert.deepStrictEqual(yield* replies, []);
      // It is asked again, knowing what was said and that its own reply was not.
      const changed = (yield* packet)?.changed.join() ?? "";
      assert.include(changed, text);
      assert.include(changed, "not said");
      yield* decide(reply("And it shows two alerts."));
      assert.deepStrictEqual(yield* replies, ["And it shows two alerts."]);
    }).pipe(Effect.scoped),
);

it.effect(
  "auto-retires an idle landed bubble after 60s, resets on follow-up, and spares pending approvals",
  () =>
    Effect.gen(function* () {
      const { session, decide, threadEvents, logged } = yield* makeSession();
      const bubbleId = yield* started(session, decide);
      const land = (run: string) =>
        Queue.offer(threadEvents, {
          kind: "run",
          threadId: THREAD,
          runId: RunId.make(run),
          status: "completed",
        }).pipe(
          Effect.andThen(
            session.boards.pipe(
              Stream.filter(({ bubbles }) => bubbles[0]?.state === "landed"),
              Stream.runHead,
            ),
          ),
        );

      // Lands and stays alive for immediate follow-ups.
      yield* land("run:1");
      yield* TestClock.adjust("30 seconds");
      assert.lengthOf((yield* session.board).bubbles, 1);

      // A follow-up `add` puts it back to work so the original timer doesn't pop it.
      yield* decide({ actions: [{ kind: "add", bubbleId, text: "Check yesterday too" }] });
      yield* TestClock.adjust("40 seconds");
      assert.strictEqual((yield* session.board).bubbles[0]?.state, "preparing");

      // Lands again with a pending approval: must not auto-retire while waiting on the user.
      yield* decide({
        actions: [{ kind: "approve", bubbleId, action: "send", what: "The report", to: "Sam" }],
      });
      yield* land("run:2");
      yield* TestClock.adjust("90 seconds");
      assert.lengthOf((yield* session.board).bubbles, 1);

      // Once approved/declined and landed without pending approval, auto-retires after 60s idle.
      const approvalId = (yield* session.board).bubbles[0]!.approval!.id;
      yield* session.pop(bubbleId);
      assert.strictEqual(approvalId.startsWith("a"), true);
      yield* Queue.take(logged);

      // Fresh bubble lands with no approval -> auto-retires after 60s with why: "finished".
      const secondId = yield* started(session, decide);
      yield* land("run:3");
      yield* TestClock.adjust("59 seconds");
      assert.lengthOf((yield* session.board).bubbles, 1);
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual((yield* session.board).bubbles, []);
      const entry = yield* Queue.take(logged);
      assert.deepInclude(entry, {
        bubbleId: secondId,
        outcome: { kind: "popped", why: "finished" },
      });
    }).pipe(Effect.scoped),
);

it.effect("reports interruption intent for new speech while filtering echo and typed input", () =>
  Effect.gen(function* () {
    const { session } = yield* makeSession();
    const received = yield* Queue.unbounded<string>();
    yield* session.speechIntents!.pipe(
      Stream.runForEach((intent) => Queue.offer(received, intent)),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* session.told("Your calendar is open.", true);
    yield* session.hear(said("Your calendar"));
    yield* session.hear({ ...said("typed request", true), id: "typed", typed: true });
    yield* session.hear({ ...said("yeah"), id: "u2" });
    yield* session.hear({ ...said("yeah but wait", true), id: "u2" });
    yield* session.hear({ ...said("stop", true), id: "u3" });
    assert.deepStrictEqual(yield* Queue.takeN(received, 3), ["backchannel", "user", "stop"]);
  }).pipe(Effect.scoped),
);

it.effect("keeps one idle bubble, hands it off once and drops only the replacement on close", () =>
  Effect.gen(function* () {
    const opened = yield* Queue.unbounded<number>();
    const released: number[] = [];
    const dropped: number[] = [];
    let starts = 0;
    const standby = yield* TandemBubbles.makeStandby(
      Effect.gen(function* () {
        const id = ++starts;
        yield* Effect.addFinalizer(() => Effect.sync(() => void released.push(id)));
        yield* Queue.offer(opened, id);
        return id;
      }),
      (id) => Effect.sync(() => void dropped.push(id)),
    );
    yield* standby.listen(true);
    yield* standby.listen(true);
    assert.strictEqual(yield* Queue.take(opened), 1);
    assert.strictEqual(starts, 1);
    assert.deepStrictEqual(released, []);
    assert.strictEqual(yield* standby.claim, 1);
    assert.strictEqual(yield* Queue.take(opened), 2);
    yield* standby.listen(false);
    assert.deepStrictEqual(released, [1, 2]);
    assert.deepStrictEqual(dropped, [2]);
    assert.strictEqual(yield* standby.claim, undefined);
    assert.strictEqual(starts, 2);
  }).pipe(Effect.scoped),
);

it.effect("never reads a screen for a text-only provider and tolerates a missing frame", () =>
  Effect.gen(function* () {
    const unsupported = yield* TandemBubbles.firstFrame(
      THREAD,
      false,
      () => Effect.die("unexpected capture"),
      "",
    );
    assert.isUndefined(unsupported);
    assert.isUndefined(yield* TandemBubbles.firstFrame(THREAD, true, () => Effect.undefined, ""));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("takes the cold path during a handshake and interrupts the handshake on stop", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const closed = yield* Queue.unbounded<void>();
    const standby = yield* TandemBubbles.makeStandby(
      Queue.offer(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Queue.offer(closed, undefined)),
      ),
      () => Effect.die("an opening standby cannot be claimed"),
    );
    yield* Effect.forkScoped(standby.listen(true));
    yield* Queue.take(started);
    assert.isUndefined(yield* standby.claim);
    yield* standby.listen(false);
    yield* Queue.take(closed);
  }).pipe(Effect.scoped),
);
