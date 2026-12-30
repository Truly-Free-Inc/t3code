/**
 * The live session's hearing without the cluster call, for an app whose server has the speech model
 * (apps/server/src/desktopControl/TandemLocalHearing.ts). Cuts the microphone's audio into streams at
 * the pauses, and their words into utterances, as `RealtimeVoiceEndpointer` does on the Mac
 * (native/desktop-control/VoiceEndpointing.swift). Its clock is the audio itself. Held in memory only.
 */
import type { TandemSurfaceEvent } from "@t3tools/contracts/tandemSurface";

import {
  type CallRest,
  HEARD,
  isMeaningfulUtterance,
  loudness,
  pcmBytes,
  pcmMs,
  UnheardAudio,
} from "./tandemCallHearing.ts";

/** Quiet for this long ends a stream, which brings its last words. Where a finished sentence ends. */
const PAUSE_MS = 600;
const UTTERANCE_PAUSE_MS = 800;
/** After words that sound unfinished. */
const TRAILING_PAUSE_MS = 1_500;
/** Speech has words within this, a model's loading included, so what goes on without any is noise. */
const WORDLESS_MS = 10_000;
/** Recognition misses a first word without about 400 ms before it, and it begins quieter than that. */
const LEAD_MS = 600;
/** The call can take over once nobody has spoken for this long. */
const BREATH_MS = 400;
/** How long hearing again what the call had shown may take, a model's loading included. */
const CATCHES_UP_WITHIN_MS = 8_000;

const FILLERS = ["um", "uh", "er", "erm", "hmm", "mm"];
const UNFINISHED = new Set(
  `a an the and or but so because for to of with in on at from about like is was are if that which my
  your`
    .split(/\s+/)
    .concat(FILLERS),
);

/** The recognizer puts a period at every pause, so the last word outranks it. */
const pauseAfter = (text: string) => {
  const last = /([\p{L}']+)[^\p{L}']*$/u.exec(text.toLowerCase())?.[1] ?? "";
  if (UNFINISHED.has(last) || /[,…]$/.test(text)) return TRAILING_PAUSE_MS;
  return /[.?!]$/.test(text) ? PAUSE_MS : UTTERANCE_PAUSE_MS;
};

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => word !== "");
const keyOf = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** How far each beginning of `heard` is from all of `said`: `differ` is 0 to 1, a missed item 0.5. */
const distances = <A>(
  heard: ReadonlyArray<A>,
  said: ReadonlyArray<A>,
  differ: (a: A, b: A) => number,
) => {
  let row = said.map((_, at) => (at + 1) / 2);
  const all = [row.at(-1) ?? 0];
  heard.forEach((item, index) => {
    let corner = index / 2;
    let left = (index + 1) / 2;
    row = row.map((above, at) => {
      left = Math.min(above + 0.5, left + 0.5, corner + differ(item, said[at]!));
      corner = above;
      return left;
    });
    all.push(left);
  });
  return all;
};
const wordsDiffer = (a: string, b: string) =>
  distances([...a], [...b], (x, y) => (x === y ? 0 : 1)).at(-1)! / Math.max(a.length, b.length, 1);

/** Without the words it begins with that the call had. It may hear them differently, or miss some. */
const withoutRepeats = (text: string, repeats: ReadonlyArray<string>) => {
  if (repeats.length === 0) return text;
  const words = wordsOf(text);
  const heard = words.slice(0, repeats.length + 2).map(keyOf);
  const all = distances(heard, repeats.map(keyOf), wordsDiffer);
  return words.slice(all.lastIndexOf(Math.min(...all))).join(" ");
};

interface Stream {
  readonly id: number;
  readonly startedAt: number;
  text: string;
  /** When its last sound was heard. */
  spokeAt: number;
  /** When its words last changed. */
  changedAt: number;
  done: boolean;
}

interface Utterance {
  readonly id: string;
  /** What the call heard of it: the words that stand, and all of them. */
  readonly before: { readonly stands: string; readonly shown: string };
  /** Words its audio begins with that were the call's. */
  readonly repeats: ReadonlyArray<string>;
  readonly streams: Stream[];
  /** Whatever is said next is another one. */
  over: boolean;
  /** While words the call had shown are heard again, fewer of them would look like a correction. */
  catchingUp: { readonly words: number; readonly until: number } | undefined;
  told: string;
}

export interface TandemLocalHearingPorts {
  readonly emit: (
    event: Extract<TandemSurfaceEvent, { readonly event: "local-audio" | "local-end" }>,
  ) => void;
  readonly say: (utterance: {
    readonly id: string;
    readonly text: string;
    readonly final: boolean;
    /** How much audio was heard after these words. */
    readonly behindMs: number;
  }) => void;
  /** Every word of what was heard is out. */
  readonly heardOut: () => void;
}

export class TandemLocalHearing {
  private readonly ports: TandemLocalHearingPorts;
  /** Oldest first; only the last can still go on. */
  private utterances: Utterance[] = [];
  private stream: Stream | undefined;
  private streams = 0;
  private count = 0;
  private now = 0;
  private spokeAt = -Infinity;
  private readonly lead = new UnheardAudio();
  /** For the next utterance. */
  private repeats: ReadonlyArray<string> = [];
  private resuming = false;

  constructor(ports: TandemLocalHearingPorts) {
    this.ports = ports;
  }

  /** Nobody is speaking, and every word is out. */
  get paused() {
    return this.utterances.length === 0 && this.now - this.spokeAt > BREATH_MS;
  }

  get isHeardOut() {
    return this.utterances.length === 0;
  }

  hears(pcm: Uint8Array) {
    this.now += pcmMs(pcm.length);
    if (loudness(pcm) > HEARD) this.spokeAt = this.now;
    if (this.stream === undefined) {
      this.lead.add(pcm);
      if (this.spokeAt < this.now) {
        this.lead.keepLast(pcmBytes(LEAD_MS));
        return this.settle();
      }
      this.begin();
      for (const piece of this.lead.take()) this.send(piece);
    } else {
      this.send(pcm);
    }
    const stream = this.stream!;
    if (this.spokeAt === this.now) stream.spokeAt = this.now;
    if (this.now - this.spokeAt >= PAUSE_MS) this.endStream();
    else if (this.now - Math.max(stream.startedAt, stream.changedAt) >= WORDLESS_MS) {
      this.endStream();
      this.last!.over = true;
    }
    this.settle();
  }

  /** What the server heard. */
  words(id: number, text: string, done: boolean) {
    const utterance = this.utterances.find((one) => one.streams.some((stream) => stream.id === id));
    const stream = utterance?.streams.find((one) => one.id === id);
    if (utterance === undefined || stream === undefined) return;
    if (text !== stream.text) stream.changedAt = this.now;
    stream.text = text;
    stream.done = done;
    // It ends one by itself only when it failed. The next sound starts another.
    if (done && this.stream === stream) this.stream = undefined;
    this.settle();
  }

  /** Goes on where the call stopped. */
  resume({ cutOff, repeats }: CallRest, audio: ReadonlyArray<Uint8Array>) {
    this.lead.clear();
    this.repeats = repeats;
    const utterance = cutOff && this.addUtterance(cutOff.id, cutOff);
    if (utterance !== undefined) {
      this.spokeAt = this.now;
      utterance.told = utterance.before.shown;
    }
    // Quiet in there is no pause in what is being said now.
    this.resuming = true;
    for (const pcm of audio) this.hears(pcm);
    this.resuming = false;
    this.repeats = [];
    if (utterance !== undefined) {
      utterance.catchingUp = {
        words: wordsOf(utterance.told).length,
        until: this.now + CATCHES_UP_WITHIN_MS,
      };
    }
    this.settle();
  }

  /** No more audio is coming, and what was said is wanted. */
  finish() {
    if (this.stream !== undefined) this.endStream();
    this.lead.clear();
    if (this.last !== undefined) this.last.over = true;
    this.settle();
  }

  /** What was said is for nobody. */
  drop() {
    for (const { streams } of this.utterances) {
      for (const { id, done } of streams) {
        if (!done) this.ports.emit({ event: "local-end", stream: id, finish: false });
      }
    }
    this.utterances = [];
    this.stream = undefined;
    this.lead.clear();
    this.spokeAt = -Infinity;
  }

  /** What it kept of the quiet since the last word, for the call that takes over in a pause. */
  takeLead() {
    this.lead.keepLast(pcmBytes(Math.min(LEAD_MS, this.now - this.spokeAt)));
    return this.lead.take();
  }

  private get last() {
    return this.utterances.at(-1);
  }

  private addUtterance(id: string, before = { stands: "", shown: "" }) {
    const utterance: Utterance = {
      id,
      before,
      repeats: this.repeats,
      streams: [],
      over: false,
      catchingUp: undefined,
      told: "",
    };
    this.repeats = [];
    this.utterances.push(utterance);
    return utterance;
  }

  private begin() {
    this.streams += 1;
    const stream: Stream = {
      id: this.streams,
      startedAt: this.now,
      text: "",
      spokeAt: this.now,
      changedAt: this.now,
      done: false,
    };
    const utterance =
      this.last?.over === false ? this.last : this.addUtterance(`pc:${(this.count += 1)}`);
    utterance.streams.push(stream);
    this.stream = stream;
  }

  private send(pcm: Uint8Array) {
    this.ports.emit({ event: "local-audio", stream: this.stream!.id, pcm });
  }

  private endStream() {
    this.ports.emit({ event: "local-end", stream: this.stream!.id, finish: true });
    this.stream = undefined;
  }

  /** Tells what is new, and finishes what is over, oldest first. */
  private settle() {
    if (this.resuming) return;
    const waited = this.utterances.length > 0;
    for (;;) {
      const [utterance] = this.utterances;
      if (utterance === undefined) break;
      const { id, before, repeats, streams, catchingUp } = utterance;
      const all = streams.flatMap(({ text }) => (text === "" ? [] : [text])).join(" ");
      const heard = withoutRepeats(all, repeats);
      const done = streams.every((stream) => stream.done);
      const spokeAt = streams.findLast((stream) => stream.text !== "")?.spokeAt ?? this.spokeAt;
      const behindMs = this.now - spokeAt;
      const text = heard === "" && done ? before.shown : [before.stands, heard].join(" ").trim();
      const final = done && (utterance.over || this.now - this.spokeAt >= pauseAfter(text));
      if (catchingUp !== undefined && !final) {
        const behind = heard === "" || wordsOf(text).length < catchingUp.words;
        if (behind && this.now < catchingUp.until) return;
        utterance.catchingUp = undefined;
      }
      if (final) {
        this.utterances.shift();
        if (isMeaningfulUtterance(text)) this.ports.say({ id, text, final, behindMs });
      } else {
        if (text !== utterance.told && isMeaningfulUtterance(text)) {
          utterance.told = text;
          this.ports.say({ id, text, final, behindMs });
        }
        return;
      }
    }
    if (waited && this.utterances.length === 0) this.ports.heardOut();
  }
}
