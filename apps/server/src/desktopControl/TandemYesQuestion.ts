/**
 * Whether a yes was meant for the step that waits for it. The call's model reads a yes for somebody
 * else as one, so a model on the subscription is asked about the finished sentence.
 */
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import type { Step } from "./TandemApprovalRecords.ts";
import type { OpenedChat } from "./TandemFallbackSource.ts";

/** A provider process nobody asks is let go after this. */
const IDLE = Duration.minutes(5);

export const INSTRUCTIONS = `Tandem, a voice assistant, asked its user whether to do a step. The microphone then picked up what the user said, which has a word like yes in it. They may have been answering Tandem, or talking to somebody else.

Answer yes if it can be their go-ahead for the step: a yes or okay on its own, or one followed by go-ahead words, thanks, a reason that fits the step, or something more for Tandem to do.
Answer other if the words after the yes belong to a talk with another person or to another question, are read out from something, or say not now, no, or something different from the step.

Examples, when Tandem asked "Book the table for Friday?":
"Yeah." -> Nothing after it, so Tandem. yes
"Okay, book it." -> The table, told to Tandem. yes
"Yes, Friday suits everyone." -> The table on Friday, told to Tandem. yes
"Sure, and then play some music." -> Another job for Tandem. yes
"Yes darling, your shoes are by the stairs." -> Shoes, told to a partner. other
"Yeah, hi, I'm calling about my parcel." -> A parcel, told to somebody on the phone. other
"Yes, it was a long drive." -> A drive, told to somebody who asked. other
"Yes, cried the captain, full speed ahead." -> A story read aloud. other
"Yes. Actually no." -> Taken back, told to Tandem. other
"Okay, not Friday, make it Saturday." -> The table, but on another day. other
"No, make it Friday." -> The table on Friday, told to Tandem, which had another day before. yes

First write one short line: what the words after the yes are about, and who would be told that. Then, on a new line, one word: yes or other.`;

const line = (text: string) => text.replace(/\s+/g, " ").trim();
const PUT: Readonly<Record<Step["action"], (what: string, to: string) => string>> = {
  send: (what, to) => `Send ${what} to ${to}?`,
  delete: (what, to) =>
    what.toLowerCase() === to.toLowerCase() ? `Delete ${what}?` : `Delete ${what} (${to})?`,
  buy: (what, to) => `Buy ${what} from ${to}?`,
  "change-access": (what, to) => `Change access for ${to}: ${what}?`,
};

const questionText = ({ action, what, to }: Step, sentence: string) =>
  `Tandem asked: "${PUT[action](line(what), line(to))}"\nThe microphone heard: "${line(sentence)}"`;

/** Its last line; undefined when that is neither of the two words. */
const readAnswer = (text: string): boolean | undefined => {
  const last = text
    .trim()
    .split("\n")
    .at(-1)
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return last === "yes" ? true : last === "other" ? false : undefined;
};

export const make = Effect.fn("TandemYesQuestion.make")(function* (openChat: OpenedChat) {
  const scope = yield* Effect.scope;
  const open = Effect.gen(function* () {
    const own = yield* Scope.fork(scope);
    const opening = yield* openChat.pipe(Scope.provide(own), Effect.forkIn(own));
    return { opening, close: Scope.close(own, Exit.void) };
  });
  type Chat = Effect.Success<typeof open>;
  /** Started as a step begins to wait, as starting takes longer than the answer. */
  const ready = yield* Ref.make<Chat | undefined>(undefined);

  const warm = Effect.gen(function* () {
    if ((yield* Ref.get(ready)) !== undefined) return;
    const chat = yield* open;
    yield* Ref.set(ready, chat);
    yield* Effect.sleep(IDLE).pipe(
      Effect.andThen(Ref.modify(ready, (now) => (now === chat ? [true, undefined] : [false, now]))),
      Effect.flatMap((isIdle) => (isIdle ? chat.close : Effect.void)),
      Effect.forkIn(scope),
    );
  });

  return {
    warm,
    /** Undefined when nobody could say. Each question has its own chat, so none colors the next. */
    ask: Effect.fn("TandemYesQuestion.ask")(function* (step: Step, sentence: string) {
      const startedAt = yield* Clock.currentTimeMillis;
      const answerFrom = (chat: Chat) =>
        Fiber.join(chat.opening).pipe(
          Effect.flatMap(({ ask }) => ask(questionText(step, sentence))),
          Effect.ensuring(chat.close),
        );
      const warmed = yield* Ref.getAndSet(ready, undefined);
      const fresh = Effect.flatMap(open, answerFrom);
      const meant = yield* (
        // One that was started earlier may have ended since, or found nobody signed in.
        (warmed === undefined ? fresh : answerFrom(warmed).pipe(Effect.catch(() => fresh))).pipe(
          Effect.map(readAnswer),
          Effect.catch((error) =>
            Effect.logWarning("Tandem could not ask whether a yes was meant", {
              reason: error._tag,
            }).pipe(Effect.as(undefined)),
          ),
        )
      );
      yield* Effect.logInfo("tandem.yes", {
        action: step.action,
        meant,
        answeredMs: (yield* Clock.currentTimeMillis) - startedAt,
      });
      // The step waits on, so there will be another yes.
      if (meant !== true) yield* warm;
      return meant;
    }),
  };
});
