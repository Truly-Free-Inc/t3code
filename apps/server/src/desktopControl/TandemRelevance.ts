/**
 * The words that are not worth a decision: hesitations, a bare "ok", and Tandem's own voice picked
 * up by the microphone. They stay in the transcript, so the next decision reads them; everything
 * else is the model's to judge. The cluster call applies the same rule, so keep it the same as
 * TruSphere's ml/tandem-call/tandem_call/relevance.py.
 */
import { split, wordKey, type Ground, type Transcript } from "./TandemTranscript.ts";

const HESITATIONS: ReadonlyArray<string> = [
  "uh",
  "um",
  "uhm",
  "umm",
  "er",
  "erm",
  "ah",
  "hmm",
  "hm",
  "mm",
  "mhm",
];
/** Answers when Tandem asked something or an approval waits, and otherwise only "I heard you". */
const ACKNOWLEDGEMENTS: ReadonlyArray<string> = [
  "yes",
  "yeah",
  "yep",
  "yup",
  "ok",
  "okay",
  "sure",
  "right",
  "alright",
  "mm",
  "mhm",
  "mhmm",
  "mmhm",
  "mmhmm",
  "uhhuh",
];
const hesitates = new Set(HESITATIONS);
const acknowledges = new Set(ACKNOWLEDGEMENTS);
/** These also go on a request, as "delete it right now" and "make sure you ask me". */
const goesOn = new Set(["right", "sure"]);
/** An echo is at least this many words, with at least this share of them in what Tandem said. */
const ECHO_WORDS = 3;
const ECHO_SHARE = 0.8;
/** An echo begins while Tandem speaks, or just after: about this long a word, and this on top. */
const SPEAKING_MS_PER_WORD = 450;
const ECHO_AFTER_MS = 2_000;

/** Only words of answers, as "um, yes": they name no step, so they can only answer a question. */
export const isBareAnswer = (text: string) => {
  const words = split(text)
    .map(wordKey)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  return words.length > 0 && words.every((word) => acknowledges.has(word) || hesitates.has(word));
};

/** Whether it answers before it says more, as "yes, send it". */
export const opensWithYes = (text: string) => {
  const first = split(text)
    .map(wordKey)
    .find((word) => word !== "" && !hesitates.has(word));
  return (
    first !== undefined && acknowledges.has(first) && !(goesOn.has(first) && !isBareAnswer(text))
  );
};

/**
 * What Tandem told the user since `after` and before they said the words of `ground`, if they said
 * nothing else in between but words of answers.
 */
export const repliedTo = (
  told: ReadonlyArray<{ readonly text: string; readonly at: number; readonly words: number }>,
  { dropped, words }: Transcript,
  { from, said }: Pick<Ground, "from" | "said">,
  after: number,
): string | undefined => {
  if (from === undefined) return undefined;
  const others = words.filter(
    ({ text, at }, index) => (dropped + index < from || at < said) && !isBareAnswer(text),
  );
  const replies = told.filter(
    (one) =>
      one.at > after &&
      one.at <= said &&
      // Words that are gone may have been said after it.
      dropped <= one.words &&
      !others.some(({ at }) => at > one.at),
  );
  return replies.length === 0 ? undefined : replies.map(({ text }) => text).join(" ");
};

/** What Tandem last told the user. */
export interface Told {
  /** It asked something. What else it says closes that only once the user has answered. */
  readonly asked: boolean;
  readonly askedAt: number;
  readonly isAnswered: boolean;
  /** Nothing was said aloud after that question. */
  readonly askedLast: boolean;
  /** The words it last said aloud, and until when an echo of them can begin. */
  readonly aloud: ReadonlyArray<string>;
  readonly echoUntil: number;
}

export const NOTHING_TOLD: Told = {
  asked: false,
  askedAt: 0,
  isAnswered: false,
  askedLast: false,
  aloud: [],
  echoUntil: 0,
};

const keysOf = (words: ReadonlyArray<string>) => words.map(wordKey);

export const tell = (
  text: string,
  how: { readonly aloud: boolean; readonly at: number },
  before: Told = NOTHING_TOLD,
): Told => {
  const now: Told = text.includes("?")
    ? { ...before, asked: true, askedAt: how.at, isAnswered: false, askedLast: true }
    : {
        ...before,
        asked: before.asked && !before.isAnswered,
        askedLast: before.askedLast && !how.aloud,
      };
  if (!how.aloud) return now;
  const aloud = keysOf(split(text));
  return {
    ...now,
    aloud,
    echoUntil: how.at + aloud.length * SPEAKING_MS_PER_WORD + ECHO_AFTER_MS,
  };
};

/** Whether something said here begins with a "yes" or an "ok". "Is that right" doesn't. */
const acknowledgesIn = (words: ReadonlyArray<{ readonly text: string; readonly source: string }>) =>
  words.some(({ text, source }, index) => {
    const before = words.slice(0, index).filter((word) => word.source === source);
    return (
      acknowledges.has(wordKey(text)) && before.every((word) => hesitates.has(wordKey(word.text)))
    );
  });

/**
 * A decision on these words did `kinds`. A reply to a question of the user's, or work they asked for
 * besides, leaves open what Tandem asked. So does an approval with words from before it was asked.
 */
export const answered = (
  told: Told,
  words: ReadonlyArray<{ readonly text: string; readonly at: number; readonly source: string }>,
  kinds: ReadonlyArray<string>,
): Told => {
  const since = words.filter(({ at }) => at >= told.askedAt);
  const acted = kinds.some((kind) => kind !== "keep" && kind !== "ignore");
  const isAnswered =
    (since.length > 0 && kinds.includes("approved")) || (acted && acknowledgesIn(since));
  return isAnswered ? { ...told, isAnswered } : told;
};

/** Stop closes what was asked before it. */
export const stopped = (told: Told): Told => ({ ...told, asked: false });

export interface Utterance {
  /** All its words so far. */
  readonly utterance: ReadonlyArray<string>;
  /** The end of it that is new or changed. */
  readonly fresh: ReadonlyArray<string>;
  readonly startedAt: number;
  readonly approvalWaits: boolean;
}

export const isEcho = (told: Told, input: Utterance): boolean => {
  const heard = keysOf(input.utterance);
  const said = new Set(told.aloud);
  if (
    heard.length < ECHO_WORDS ||
    input.startedAt > told.echoUntil ||
    !keysOf(input.fresh).every((key) => said.has(key))
  ) {
    return false;
  }
  // A word heard more often than Tandem said it is the user's, in the same breath as the echo.
  const repeats = input.fresh.some((_, index) => {
    const upTo = heard.slice(0, heard.length - index);
    const key = upTo.at(-1);
    const times = (words: ReadonlyArray<string>) => words.filter((word) => word === key).length;
    return times(upTo) > times(told.aloud);
  });
  if (repeats) return false;
  // "Send it to Sam" answers "Shall I send it to Sam?" in its own words. An older question doesn't
  // matter here, as these words are in what was said aloud after it.
  const answering = (told.asked && told.askedLast) || input.approvalWaits;
  if (answering && !(heard[0] === told.aloud[0] && heard[1] === told.aloud[1])) return false;
  return heard.filter((key) => said.has(key)).length >= ECHO_SHARE * heard.length;
};

export const skips = (told: Told, input: Utterance): boolean => {
  const fresh = keysOf(input.fresh);
  if (fresh.length === 0) return false;
  if (isEcho(told, input)) return true;
  const answering = told.asked || input.approvalWaits;
  if (answering && fresh.some((key) => acknowledges.has(key))) return false;
  if (fresh.every((key) => hesitates.has(key))) return true;
  return (
    !answering &&
    keysOf(input.utterance).every((key) => acknowledges.has(key) || hesitates.has(key))
  );
};
