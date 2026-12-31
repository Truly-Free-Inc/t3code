import { describe, expect, it } from "@effect/vitest";

import * as TandemRelevance from "./TandemRelevance.ts";

const REPLY = "Sam wrote back, he is not free on Friday.";

/** `fresh` counts the words at the end that are new. */
const skips = (
  text: string,
  input: { said?: string; fresh?: number; at?: number; approvalWaits?: boolean } = {},
) => {
  const words = text.split(" ");
  const said =
    input.said === undefined
      ? TandemRelevance.NOTHING_TOLD
      : TandemRelevance.tell(input.said, { aloud: true, at: 0 });
  return TandemRelevance.skips(said, {
    utterance: words,
    fresh: words.slice(-(input.fresh ?? 1)),
    startedAt: input.at ?? 0,
    approvalWaits: input.approvalWaits ?? false,
  });
};

// The same cases as TruSphere's ml/tandem-call/tests/test_parts.py, so both paths judge alike.
describe("TandemRelevance", () => {
  it.each(["um", "Okay.", "mm-hm", "um yeah", "open it um"])("skips %s", (text) => {
    expect(skips(text)).toBe(true);
  });

  it("keeps an acknowledgement that is part of a sentence", () => {
    expect(skips("is that okay")).toBe(false);
    expect(skips("okay open", { fresh: 2 })).toBe(false);
  });

  it.each(["yes", "ok", "mm-hm", "um yeah"])("takes %s as an answer", (text) => {
    expect(skips(text, { said: "Shall I look for Sam?" })).toBe(false);
    expect(skips(text, { approvalWaits: true })).toBe(false);
    expect(skips(text, { said: "Sam wrote back." })).toBe(true);
  });

  it("skips a hesitation even when something was asked", () => {
    expect(skips("um", { approvalWaits: true })).toBe(true);
  });

  it("takes a yes to a question that was only written", () => {
    const written = TandemRelevance.tell("Which Sam?", { aloud: false, at: 0 });
    const heard = { utterance: ["yes"], fresh: ["yes"], startedAt: 0, approvalWaits: false };
    expect(TandemRelevance.skips(written, heard)).toBe(false);
  });

  describe("a question they were given", () => {
    const QUESTION = "Shall I send it to Sam now?";
    const STATEMENT = "The garden plan is ready for the spring.";
    type Told = TandemRelevance.Told;
    const tell = (told: Told, text: string, at: number, aloud = true) =>
      TandemRelevance.tell(text, { aloud, at }, told);
    const skipsNow = (told: Told, text: string, startedAt: number) => {
      const utterance = text.split(" ");
      return TandemRelevance.skips(told, {
        utterance,
        fresh: utterance,
        startedAt,
        approvalWaits: false,
      });
    };
    const word = (text: string, at: number, source = `u${at}`) => ({ text, at, source });
    const asked = tell(TandemRelevance.NOTHING_TOLD, QUESTION, 1_000);

    it.each([{ aloud: true }, { aloud: false }])(
      "stays open through what else they are told, aloud: $aloud",
      ({ aloud }) => {
        const question = tell(TandemRelevance.NOTHING_TOLD, QUESTION, 1_000, aloud);
        const told = tell(
          tell(question, STATEMENT, 2_000, aloud),
          "Lunch is ordered.",
          3_000,
          aloud,
        );
        expect(skipsNow(told, "yes", 20_000)).toBe(false);
      },
    );

    it.each([
      { by: "a yes that led to something", words: [word("yes", 2_000)], kinds: ["start"] },
      {
        by: "a yes after an um",
        words: [word("um", 2_000, "u"), word("yes", 2_300, "u")],
        kinds: ["reply"],
      },
      { by: "an approval", words: [word("send", 2_000)], kinds: ["approved"] },
    ] as const)("is closed by $by, with the next statement", ({ words, kinds }) => {
      const answered = TandemRelevance.answered(asked, words, kinds);
      expect(skipsNow(tell(answered, STATEMENT, 5_000), "ok", 20_000)).toBe(true);
      // The next question is a new one.
      expect(skipsNow(tell(answered, QUESTION, 5_000), "ok", 20_000)).toBe(false);
    });

    it.each([
      {
        why: "a question of theirs",
        words: [word("is", 2_000, "u"), word("Sam", 2_300, "u"), word("right", 2_600, "u")],
        kinds: ["reply"],
      },
      { why: "a yes from before it", words: [word("yes", 500)], kinds: ["start"] },
      {
        why: "an approval with words from before it",
        words: [word("send", 500)],
        kinds: ["approved"],
      },
      { why: "a yes the model waits with", words: [word("yes", 2_000)], kinds: ["keep"] },
    ] as const)("is not answered by $why", ({ words, kinds }) => {
      const told = tell(TandemRelevance.answered(asked, words, kinds), STATEMENT, 5_000);
      expect(skipsNow(told, "yes", 20_000)).toBe(false);
    });

    it("is closed by Stop", () => {
      expect(skipsNow(TandemRelevance.stopped(asked), "yes", 20_000)).toBe(true);
    });

    it("doesn't keep the echo of what was said aloud after it", () => {
      const told = tell(asked, STATEMENT, 5_000);
      expect(skipsNow(told, "plan is ready for the spring", 6_000)).toBe(true);
      // The answer in the question's own words is not in the statement.
      expect(skipsNow(told, "send it to Sam now", 6_000)).toBe(false);
      // What is only shown after it is no echo, so an answer in its own words still counts.
      expect(skipsNow(tell(asked, STATEMENT, 2_000, false), "send it to Sam", 3_000)).toBe(false);
    });
  });

  it("skips Tandem's own words, though one was misheard", () => {
    expect(skips("Sam wrote back he is not", { said: REPLY })).toBe(true);
    expect(skips("some wrote back he is", { said: REPLY })).toBe(true);
  });

  it.each([
    { why: "too short to tell", text: "wrote back" },
    { why: "more than an echo", text: "Sam wrote back he is not free stop" },
    { why: "long after it", text: "Sam wrote back", at: 60_000 },
  ])("keeps what is $why", ({ text, at = 0 }) => {
    expect(skips(text, { said: REPLY, at })).toBe(false);
  });

  it("tells an answer in the question's own words from its echo", () => {
    const said = "Shall I send it to Sam?";
    expect(skips("shall I send it", { said })).toBe(true);
    expect(skips("send it to Sam", { said })).toBe(false);
    // Answered at once, both are one utterance.
    expect(skips("Shall I send it to Sam? Send", { said })).toBe(false);
  });
});
