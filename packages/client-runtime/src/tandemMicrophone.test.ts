import { TandemCallClientFrame } from "@t3tools/contracts/tandemCall";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { OpenTandemCallSocket } from "./tandemCallConnection.ts";
import { pcmBytes } from "./tandemCallHearing.ts";
import { TandemMicrophone, type TandemMicrophoneFace } from "./tandemMicrophone.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const HELLO: TandemCallClientFrame = {
  type: "hello",
  protocol: 1,
  rules: "",
  listening: "off",
  bubbles: [],
};

/** A microphone whose audio is numbered 100 ms pieces, and the relay's end of its calls. */
function setup() {
  const said: Array<unknown> = [];
  const problems: Array<unknown> = [];
  /** What this PC was given to hear: each piece by its number, and where a stream ended. */
  const heardHere: Array<number | string> = [];
  let stream = 0;
  /** How much of it there is. */
  let streamMs = 0;
  const relays: Array<{
    readonly on: Parameters<OpenTandemCallSocket>[1];
    /** Frames by type, and each audio frame by its number. */
    readonly got: Array<string | number>;
    closed: boolean;
    /** Whether it answers pings. */
    answers: boolean;
  }> = [];
  let turn: number | null = null;
  let face: TandemMicrophoneFace | undefined;
  const microphone = new TandemMicrophone({
    capture: (next) => (turn = next),
    openSocket: ({ endpoint }, on) => {
      if (!URL.canParse(endpoint)) throw new SyntaxError("Invalid URL");
      const relay = { on, got: [] as Array<string | number>, closed: false, answers: true };
      relays.push(relay);
      return {
        send: (data) => {
          if (typeof data !== "string") return void relay.got.push(data[0]!);
          const frame = JSON.parse(data) as TandemCallClientFrame;
          relay.got.push(
            frame.type === "mic" || frame.type === "listening"
              ? `${frame.type} ${frame.state}`
              : frame.type,
          );
        },
        ping: () => {
          if (relay.answers) on.pong();
        },
        close: () => (relay.closed = true),
      };
    },
    emit: (event) => {
      if (event.event === "local-audio") {
        if (stream !== event.stream) streamMs = 0;
        stream = event.stream;
        streamMs += 100;
        heardHere.push(event.pcm[0]!);
      } else if (event.event === "local-end") {
        heardHere.push(event.finish ? "finish" : "drop");
      } else said.push(event);
    },
    chime: () => {},
    hush: () => {},
    problem: (what) => problems.push(what),
    changed: (next) => (face = next),
  });
  const connect = (callId: string) => {
    microphone.line({ connect: { callId, endpoint: "wss://relay.test", token: "t" } });
    const relay = relays.at(-1)!;
    relay.on.opened();
    return relay;
  };
  const join = (callId: string) => {
    const relay = connect(callId);
    microphone.line({ callId, hello: HELLO });
    relay.on.text(JSON.stringify({ type: "ready", protocol: 1, model: "m", speechModel: "s" }));
    return relay;
  };
  return {
    microphone,
    said,
    problems,
    heardHere,
    /** The words of the newest stream so far, or once it is done, in the first `audioMs` of it. */
    hear: (text: string, done = false, audioMs = streamMs) =>
      microphone.localWords(stream, text, done, audioMs),
    connect,
    join,
    speak: (...pieces: ReadonlyArray<number>) => {
      for (const piece of pieces) {
        vi.advanceTimersByTime(100);
        if (turn !== null) microphone.hears(turn, new Uint8Array(pcmBytes(100)).fill(piece));
      }
    },
    words: (
      relay: (typeof relays)[number],
      rev: number,
      audioMs: number,
      settled: ReadonlyArray<string>,
      tail: ReadonlyArray<string>,
      final = false,
    ) =>
      relay.on.text(
        JSON.stringify({ type: "transcript", rev, keep: 0, settled, tail, audioMs, final }),
      ),
    capturing: () => turn !== null,
    face: () => face,
  };
}

it("what is said before the call joins reaches it, and nothing after the microphone goes off", () => {
  const { microphone, said, connect, speak, capturing } = setup();
  microphone.toggle();
  expect(said).toEqual([
    { event: "listening", state: "listening" },
    { event: "call", state: "wanted" },
  ]);
  speak(1);
  const relay = connect("a");
  expect(said.at(-1)).toEqual({ event: "call", callId: "a", state: "idle" });
  microphone.line({ callId: "a", stay: true });
  speak(2);
  expect(relay.got).toEqual([]);
  microphone.line({ callId: "a", hello: HELLO });
  speak(3);
  expect(relay.got).toEqual(["hello", "mic open", 1, 2, 3]);

  relay.got.length = 0;
  microphone.toggle();
  speak(4);
  microphone.line({ callId: "a", frame: { type: "spoke", text: "Done" } });
  microphone.line({ callId: "a", frame: { type: "screen", summary: "Mail" } });
  expect(capturing()).toBe(false);
  expect(relay.got).toEqual(["mic closed", "listening off"]);

  relay.got.length = 0;
  microphone.toggle();
  speak(5);
  expect(relay.got).toEqual(["mic open", "listening listening", "screen", 5]);
});

it("a dropped call's words are finished, and the next call hears what came after them", () => {
  const { microphone, said, join, speak, words, problems } = setup();
  microphone.toggle();
  const first = join("a");
  speak(1, 2, 3);
  words(first, 4, 200, ["open"], ["my"]);
  said.length = 0;
  first.on.closed(1006);
  expect(said).toEqual([
    {
      event: "utterance",
      id: "a:1",
      text: "open my",
      call: { callId: "a", rev: 4, settled: 1, audioMs: 200 },
      // The call had been sent 100 ms more than these words cover.
      quietMs: 100,
    },
    { event: "call", callId: "a", state: "ended", reason: "dropped" },
  ]);
  speak(4);
  expect(join("b").got).toEqual(["hello", "mic open", 3, 4]);
  expect(problems).toEqual([]);
});

it("the microphone goes off when nobody can hear, and asleep it is open only for a call", () => {
  const { microphone, problems, join, speak, capturing, connect } = setup();
  microphone.toggle();
  microphone.line({ refused: "busy" });
  expect(capturing()).toBe(false);
  expect(problems).toHaveLength(1);

  // A connection that never takes the microphone.
  microphone.toggle();
  connect("a");
  vi.advanceTimersByTime(30_000);
  expect(capturing()).toBe(false);
  expect(problems).toHaveLength(2);

  microphone.toggle();
  const relay = join("b");
  microphone.sleep(true);
  relay.on.closed(4503);
  microphone.line({ refused: "offline" });
  vi.advanceTimersByTime(60_000);
  expect(capturing()).toBe(false);
  expect(problems).toHaveLength(2);
  // There again to hear the user come back.
  const next = join("c");
  expect(capturing()).toBe(true);
  speak(1);
  expect(next.got).toEqual(["hello", "mic open", 1]);
  next.on.closed(1006);
  expect(capturing()).toBe(false);
  microphone.sleep(false);
  expect(capturing()).toBe(true);
  // Off, no call opens it.
  microphone.toggle();
  join("d");
  expect(capturing()).toBe(false);
});

it("a held key is heard from its press, and the microphone goes off after the last words", () => {
  const { microphone, said, join, speak, words, capturing, problems } = setup();
  microphone.controlKey("pressed");
  speak(1);
  microphone.controlKey("abandoned");
  expect(said).toEqual([]);
  expect(capturing()).toBe(false);

  microphone.controlKey("pressed");
  speak(2);
  microphone.controlKey("hold");
  speak(3);
  microphone.controlKey("hold-ended");
  speak(4);
  expect(capturing()).toBe(false);
  const relay = join("a");
  expect(relay.got).toEqual(["hello", "mic open", 2, 3, "mic closed"]);
  // No audio follows a closed microphone, so the wait for the words counts too.
  vi.advanceTimersByTime(800);
  words(relay, 1, 200, ["Stop"], [], true);
  expect(said.slice(-2)).toMatchObject([
    { event: "utterance", text: "Stop", quietMs: 900 },
    { event: "listening", state: "off" },
  ]);

  // The last words never come.
  microphone.controlKey("pressed");
  microphone.controlKey("hold");
  microphone.controlKey("hold-ended");
  vi.advanceTimersByTime(10_000);
  expect(microphone.isOn).toBe(false);
  expect(relay.closed).toBe(true);
  expect(problems).toHaveLength(1);
});

it("words are as old as the audio they were heard in", () => {
  const { microphone, said, join, speak, words } = setup();
  const ages = () =>
    said.flatMap((event) =>
      "quietMs" in (event as object) ? [(event as { quietMs: number }).quietMs] : [],
    );
  microphone.toggle();
  speak(1, 2);
  vi.advanceTimersByTime(50);
  const relay = join("a");
  // Heard before the call had it.
  words(relay, 1, 100, [], ["email"]);
  expect(ages()).toEqual([150]);
  vi.setSystemTime(0);
  words(relay, 2, 200, [], ["email", "Sam"]);
  expect(ages().at(-1)).toBe(50);

  // Turned off and on again, with new audio on its way before the last words of the old.
  microphone.toggle();
  vi.advanceTimersByTime(2_000);
  microphone.toggle();
  speak(3);
  words(relay, 3, 200, ["email", "Sam"], ["Rivers"]);
  expect(ages().at(-1)).toBe(2_150);
  // The same words once more, now that the call has heard further.
  words(relay, 4, 300, ["email", "Sam", "Rivers."], []);
  expect(ages().at(-1)).toBe(2_150);
});

it("the pill says who hears the user", () => {
  const { microphone, join, speak, face } = setup();
  microphone.toggle();
  expect(face()).toMatchObject({ listening: true, connecting: true, onCall: false });
  join("a");
  speak(40);
  expect(face()).toEqual({
    listening: true,
    sleeping: false,
    connecting: false,
    hearing: true,
    onCall: true,
  });
  microphone.end();
  expect(face()).toMatchObject({ listening: false, hearing: false, onCall: false });
});

it("what the session decides reaches an open microphone, and never opens one", () => {
  const { microphone, join, capturing } = setup();
  microphone.line({ microphone: "listening" });
  expect(capturing()).toBe(false);
  microphone.toggle();
  const relay = join("a");
  microphone.line({ microphone: "sleeping" });
  expect(relay.got.at(-1)).toBe("listening sleeping");
  microphone.line({ microphone: "off" });
  expect(capturing()).toBe(false);
  expect(relay.got.slice(-2)).toEqual(["mic closed", "listening off"]);
});

it("a connection that goes quiet counts as dropped, and the next call hears the rest", () => {
  const { microphone, said, join, speak, words, problems, capturing } = setup();
  microphone.toggle();
  const first = join("a");
  words(first, 1, 0, [], []);
  first.answers = false;
  speak(1);
  vi.advanceTimersByTime(10_000);
  expect(said.at(-1)).toEqual({ event: "call", callId: "a", state: "ended", reason: "dropped" });
  speak(2);
  expect(join("b").got).toEqual(["hello", "mic open", 1, 2]);
  expect(capturing()).toBe(true);
  expect(problems).toEqual([]);
});

it("what was heard under one account never reaches a call under another", () => {
  const { microphone, said, join, speak, words, problems, capturing } = setup();
  microphone.toggle();
  speak(1);
  microphone.line({ accountChanged: true });
  speak(2);
  const relay = join("a");
  expect(relay.got).toEqual(["hello", "mic open", 2]);
  words(relay, 1, 100, [], ["email"]);
  expect(said.at(-1)).not.toHaveProperty("otherAccount", true);
  // Also when the server had already forgotten the call.
  microphone.line({ accountChanged: true });
  // The words the call had are still wanted, but not by the new account's call.
  expect(
    said.filter((event) => (event as { text?: string }).text === "email").at(-1),
  ).toMatchObject({ event: "utterance", otherAccount: true });
  speak(3);
  expect(relay.closed).toBe(true);
  expect(relay.got).toHaveLength(3);
  expect(capturing()).toBe(false);
  expect(problems).toHaveLength(1);
});

it("a helper that ended takes the call and the microphone with it, and says so", () => {
  const { microphone, said, join, speak, problems, capturing } = setup();
  microphone.controlKey("pressed");
  microphone.helperGone();
  expect(capturing()).toBe(false);
  expect(problems).toEqual([]);
  microphone.toggle();
  const relay = join("a");
  microphone.helperGone();
  speak(1);
  expect(relay.closed).toBe(true);
  expect(relay.got).toEqual(["hello", "mic open"]);
  expect(said.at(-1)).toEqual({ event: "listening", state: "off" });
  expect(problems).toHaveLength(1);
});

it("a call whose address can't be opened ends like any other", async () => {
  const { microphone, said } = setup();
  microphone.toggle();
  microphone.line({ connect: { callId: "a", endpoint: "not an address", token: "t" } });
  await Promise.resolve();
  expect(said.at(-1)).toEqual({ event: "call", callId: "a", state: "ended", reason: "dropped" });
});

/** Piece 1 is quiet, and the later ones are speech. */
const QUIET = [1, 1, 1, 1, 1, 1, 1, 1];

it("without a call this PC hears, and the microphone stays on however the call is refused", () => {
  const { microphone, said, speak, heardHere, hear, problems, capturing, face } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  microphone.line({ refused: "busy" });
  speak(...QUIET, 60, 61);
  // The start of a word is quieter than the rest of it, and silence is not worth hearing.
  expect(heardHere).toEqual([1, 1, 1, 1, 1, 1, 60, 61]);
  hear("Open the");
  hear("Open the");
  speak(...QUIET);
  expect(heardHere.at(-1)).toBe("finish");
  // Its words end in the middle of a sentence, so the rest belongs to it.
  speak(70);
  microphone.localWords(1, "Open the.", true, 1_400);
  hear("mail");
  speak(...QUIET);
  hear("mail for Sam", true);
  expect(said.slice(2)).toEqual([
    { event: "transcript", id: "pc:1", text: "Open the", quietMs: 0 },
    // As old as they are, whatever is being said by the time they come.
    { event: "transcript", id: "pc:1", text: "Open the.", quietMs: 900 },
    { event: "transcript", id: "pc:1", text: "Open the. mail", quietMs: 0 },
    { event: "utterance", id: "pc:1", text: "Open the. mail for Sam", quietMs: 800 },
  ]);
  vi.advanceTimersByTime(60_000);
  expect(capturing()).toBe(true);
  expect(problems).toEqual([]);
  expect(face()).toMatchObject({ connecting: false, onCall: false });

  // The model went away, and there is still no call.
  microphone.localHearing(false);
  expect(capturing()).toBe(false);
  expect(problems).toHaveLength(1);
});

it("the call takes over in a pause, and this PC goes on from its last settled word", () => {
  const { microphone, said, speak, heardHere, hear, connect, words } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  speak(60);
  const relay = connect("a");
  const offers = () => said.filter((event) => (event as { state?: string }).state === "idle");
  expect(offers()).toHaveLength(0);
  speak(...QUIET);
  hear("Wait.", true);
  speak(1);
  expect(offers()).toHaveLength(1);
  // Too late: the user speaks again.
  speak(61);
  microphone.line({ callId: "a", hello: HELLO });
  expect(relay.got).toEqual([]);
  speak(...QUIET);
  hear("Go ahead.", true);
  speak(1);
  expect(offers()).toHaveLength(2);
  microphone.line({ callId: "a", hello: HELLO });
  heardHere.length = 0;
  relay.got.splice(0, 2);
  const before = relay.got.length;
  speak(62, 63, 64, 65);
  expect(heardHere).toEqual([]);
  words(relay, 1, before * 100 + 100, [], ["Open"]);
  words(relay, 2, before * 100 + 300, ["Open"], ["my", "male"]);

  said.length = 0;
  relay.on.closed(1006);
  // From before "Open", as the first word of any audio is easily missed. It isn't said twice.
  expect(heardHere.slice(-4)).toEqual([62, 63, 64, 65]);
  // Fewer words than the call had shown would look like a correction.
  hear("open my");
  speak(66);
  expect(said).toEqual([{ event: "call", callId: "a", state: "ended", reason: "dropped" }]);
  hear("open my mail");
  speak(...QUIET);
  // It can miss the word it was to begin with.
  hear("my mail now.", true);
  expect(said.slice(1)).toEqual([
    { event: "transcript", id: "a:1", text: "Open my mail", quietMs: 0 },
    { event: "utterance", id: "a:1", text: "Open my mail now.", quietMs: 800 },
  ]);
});

it("asleep or off, this PC hears nothing", () => {
  const { microphone, said, speak, heardHere, hear } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  speak(60);
  microphone.sleep(true);
  hear("Private", true);
  speak(61);
  expect(heardHere).toEqual([60, "drop"]);
  expect(said).not.toContainEqual(expect.objectContaining({ event: "transcript" }));
  microphone.sleep(false);
  speak(62);
  expect(heardHere).toEqual([60, "drop", 62]);

  // What was said before it went off still counts, as on the call.
  microphone.toggle();
  speak(63);
  hear("Stop.", true);
  expect(heardHere).toEqual([60, "drop", 62, "finish"]);
  expect(said.at(-1)).toEqual({
    event: "utterance",
    id: "pc:2",
    text: "Stop.",
    quietMs: 100,
  });
  microphone.end();
  speak(64);
  expect(heardHere).toHaveLength(4);
});

it("a held key is heard here from its press, and the microphone goes off after the last words", () => {
  const { microphone, said, speak, heardHere, hear, capturing, connect } = setup();
  microphone.localHearing(true);
  microphone.controlKey("pressed");
  speak(60);
  expect(heardHere).toEqual([]);
  microphone.controlKey("hold");
  speak(61);
  microphone.controlKey("hold-ended");
  expect(capturing()).toBe(false);
  expect(heardHere).toEqual([60, 61, "finish"]);
  vi.advanceTimersByTime(900);
  hear("Stop.", true);
  expect(said.slice(-2)).toEqual([
    { event: "utterance", id: "pc:1", text: "Stop.", quietMs: 900 },
    { event: "listening", state: "off" },
  ]);

  // Nothing was said, and the open connection is asked first.
  connect("a");
  microphone.controlKey("pressed");
  microphone.controlKey("hold");
  microphone.controlKey("hold-ended");
  expect(said.at(-1)).toEqual({ event: "call", callId: "a", state: "idle" });
  microphone.line({ callId: "a", stay: true });
  expect(said.at(-1)).toEqual({ event: "listening", state: "off" });
});

it("a key held again before the last words are in is heard, and the pill shows what the microphone does", () => {
  const { microphone, said, join, speak, words, face, capturing, heardHere, hear, problems } =
    setup();
  const hold = (...pieces: ReadonlyArray<number>) => {
    microphone.controlKey("pressed");
    speak(...pieces);
    microphone.controlKey("hold");
    expect(face()).toMatchObject({ listening: true });
    microphone.controlKey("hold-ended");
    expect(face()).toMatchObject({ listening: false, connecting: false, onCall: false });
    expect(capturing()).toBe(false);
  };
  // Nobody has heard the first yet.
  hold(1);
  hold(2);
  const relay = join("a");
  expect(relay.got).toEqual(["hello", "mic open", 1, 2, "mic closed"]);
  hold(3);
  expect(relay.got.slice(5)).toEqual(["mic open", 3, "mic closed"]);
  // The last words come while the key is down.
  microphone.controlKey("pressed");
  speak(4);
  words(relay, 1, 300, ["Stop"], [], true);
  expect(said.at(-1)).toEqual({ event: "listening", state: "off" });
  speak(5);
  microphone.controlKey("hold");
  expect(relay.got.slice(-3)).toEqual(["listening listening", 4, 5]);
  microphone.controlKey("hold-ended");
  words(relay, 2, 500, ["Stop", "it"], [], true);
  expect(said.at(-1)).toEqual({ event: "listening", state: "off" });
  relay.on.closed(1006);

  microphone.localHearing(true);
  hold(60);
  hold(61);
  expect(heardHere).toEqual([60, "finish", 61, "finish"]);
  // And turned on for good instead.
  microphone.toggle();
  expect(face()).toMatchObject({ listening: true });
  microphone.localWords(1, "Open", true, 100);
  hear("Mail", true);
  vi.advanceTimersByTime(10_000);
  expect(capturing()).toBe(true);
  microphone.toggle();

  // The words never come, which no download would change.
  expect(problems).toEqual([]);
  hold(62);
  vi.advanceTimersByTime(10_000);
  expect(problems).toEqual([{ needsModel: false }]);
});

it("words heard here are as old as their own sound", () => {
  const { microphone, said, speak, hear } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  speak(60, 61, 62, 63, 64, 65, 66, 67);
  hear("Open", false, 300);
  expect(said.at(-1)).toMatchObject({ text: "Open", quietMs: 500 });
  speak(68, 1, 1, 1);
  // Nothing was said in the quiet at the end.
  hear("Open mail", false, 1_200);
  expect(said.at(-1)).toMatchObject({ text: "Open mail", quietMs: 300 });
  speak(70);
  hear("Open mail.");
  expect(said.at(-1)).toMatchObject({ text: "Open mail.", quietMs: 400 });
});

it("words heard here that were taken back are gone", () => {
  const { microphone, said, speak, hear } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  speak(60);
  hear("Delete it");
  speak(...QUIET);
  hear("", true);
  expect(said.at(-1)).toMatchObject({ event: "transcript", id: "pc:1", text: "" });
});

it("what this PC heard before the account changed is marked, however late its words come", () => {
  const { microphone, said, join, speak, hear } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  // The call had no words for it yet.
  join("a");
  speak(60);
  microphone.line({ accountChanged: true });
  speak(...QUIET);
  hear("Email Sam.", true);
  expect(said.at(-1)).toMatchObject({ event: "utterance", id: "pc:1", otherAccount: true });
  // This PC was hearing it.
  speak(61);
  microphone.line({ accountChanged: true });
  speak(...QUIET);
  hear("Email Kim.", true);
  expect(said.at(-1)).toMatchObject({ event: "utterance", id: "pc:2", otherAccount: true });
  speak(62, ...QUIET);
  hear("Open Mail.", true);
  expect(said.at(-1)).toMatchObject({ event: "utterance", id: "pc:3" });
  expect(said.at(-1)).not.toHaveProperty("otherAccount");
});

it.each([
  ["the mail", "send it the mail"],
  ["send it to Sam", "send it to Sam"],
  // It can miss the word it was to begin with.
  ["it to Sam", "send it to Sam"],
  // Losing any of these would turn it around.
  ["send not today", "send it send not today"],
  ["to Sam", "send it to Sam"],
  ["in March", "send it in March"],
])('after the call\'s "send it", hearing %j here is %j', (heard, whole) => {
  const { microphone, said, join, speak, words, hear } = setup();
  microphone.localHearing(true);
  microphone.toggle();
  const relay = join("a");
  speak(60, 61, 62);
  words(relay, 1, 200, [], ["send", "it"]);
  words(relay, 2, 300, ["send", "it"], ["now"]);
  relay.on.closed(1006);
  speak(...QUIET);
  hear(heard, true);
  speak(...QUIET);
  expect(said.at(-1)).toMatchObject({ event: "utterance", id: "a:1", text: whole });
});

it.each(["off", "sleeping"] as const)(
  "a word said again after the microphone was %s is another one",
  (state) => {
    const { microphone, said, join, speak, words, hear } = setup();
    microphone.localHearing(true);
    microphone.toggle();
    const relay = join("a");
    speak(60);
    words(relay, 1, 100, ["stop"], []);
    if (state === "off") {
      microphone.toggle();
      microphone.toggle();
    } else {
      microphone.sleep(true);
      microphone.sleep(false);
    }
    speak(61);
    relay.on.closed(1006);
    speak(...QUIET);
    hear("Stop.", true);
    expect(said.at(-1)).toMatchObject({ event: "utterance", id: "pc:1", text: "Stop." });
  },
);
