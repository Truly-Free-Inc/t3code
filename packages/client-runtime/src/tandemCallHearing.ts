/**
 * What the cluster call has heard and the audio it hasn't, for an app that holds the call itself. The
 * Mac's helper has its own copy in Swift (native/desktop-control/TandemCallHearing.swift).
 * Held in memory only.
 */
import type { TandemCallServerFrame } from "@t3tools/contracts/tandemCall";

type Transcript = Extract<TandemCallServerFrame, { readonly type: "transcript" }>;

export interface CallUtterance {
  readonly id: string;
  /** All of it so far; empty when the call took it back. */
  readonly text: string;
  /** How many of its words can no longer change. */
  readonly settled: number;
  readonly final: boolean;
}

export interface CallRest {
  /** The utterance being said: its words that stand, and all of them. */
  readonly cutOff:
    | { readonly id: string; readonly stands: string; readonly shown: string }
    | undefined;
  /** Words that stand and are in the audio all the same, at its start. */
  readonly repeats: ReadonlyArray<string>;
}

/** Recognition misses the first words of audio that begins right at them, so it begins earlier. */
const RUN_UP_MS = 1_500;
/** A word the call hasn't told after this long wasn't said. */
const TOLD_WITHIN_MS = 3_000;

interface Span {
  readonly id: string;
  readonly start: number;
  /** Where it ended, once every word of it was settled. */
  end?: number | undefined;
}

/** Cuts the call's running transcript into utterances. */
export class TandemCallWords {
  private words: ReadonlyArray<string> = [];
  private settled = 0;
  private readonly spans: Span[] = [];
  private count = 0;
  /** How many words the call had at a moment, and how far in the audio that was. */
  private marks: Array<{ readonly words: number; readonly ms: number }> = [{ words: 0, ms: 0 }];
  /** The newest mark that settled words reached. */
  private passed = { words: 0, ms: 0 };
  /** Words up to here may be from before the audio somebody would hear again. */
  private old = { words: 0, fromMs: 0, untilMs: 0 };
  private readonly callId: string;

  constructor(callId: string) {
    this.callId = callId;
  }

  /** Audio from before `ms` is not heard again, and its words can still be on their way. */
  startOver(ms: number) {
    if (ms === this.old.fromMs) return;
    this.old = { words: this.words.length, fromMs: ms, untilMs: ms + TOLD_WITHIN_MS };
  }

  /** The call told every word of the audio it has. */
  toldAll() {
    this.old.untilMs = 0;
  }

  take({
    keep,
    settled,
    tail,
    audioMs,
  }: Pick<Transcript, "keep" | "settled" | "tail" | "audioMs">) {
    const before = this.words;
    const kept = Math.min(keep, before.length);
    this.words = [...before.slice(0, kept), ...settled, ...tail];
    this.settled = kept + settled.length;
    const { words, spans } = this;
    if (audioMs < this.old.untilMs) this.old.words = words.length;
    const changedAt = words.findIndex((word, at) => word !== before[at]);
    const same = changedAt === -1 ? words.length : changedAt;
    this.marks = this.marks.filter((mark) => mark.words <= same);
    // The next word may already be in the audio before the call tells it, so the first moment counts.
    if (this.marks.at(-1)?.words !== words.length) {
      this.marks.push({ words: words.length, ms: audioMs });
    }
    const passed = this.marks.findLast((mark) => mark.words <= this.settled) ?? this.passed;
    this.passed = { words: passed.words, ms: Math.max(passed.ms, audioMs - TOLD_WITHIN_MS) };
    const again = this.marks.findLastIndex(({ ms }) => ms <= this.passed.ms - RUN_UP_MS);
    if (again > 0) this.marks.splice(0, again);

    const changed: CallUtterance[] = [];
    while (spans.length > 1) {
      const last = spans.at(-1)!;
      if (last.start <= same && last.start < words.length) break;
      changed.push({ id: last.id, text: "", settled: 0, final: true });
      spans.pop();
    }
    const last = spans.at(-1);
    if (last === undefined) {
      if (words.length === 0) return changed;
      this.begin(0);
    } else if (last.end !== undefined) {
      if (same < last.end) last.end = undefined;
      else if (words.length > last.end) this.begin(last.end);
      else return changed;
    }
    const now = spans.at(-1)!;
    const final = tail.length === 0 && words.length > now.start;
    if (final) now.end = words.length;
    changed.push(this.utterance(now, final));
    return changed;
  }

  /** What was being said, for when the call ends in the middle of it. */
  get unfinished(): CallUtterance | undefined {
    const last = this.spans.at(-1);
    if (last === undefined || last.end !== undefined || last.start >= this.words.length) {
      return undefined;
    }
    return this.utterance(last, true);
  }

  /** Where in the audio somebody else would have to begin to hear what doesn't stand yet. */
  get againFromMs() {
    return this.marks[0]?.ms ?? this.passed.ms;
  }

  /** For whoever hears the audio from `againFromMs` on again. */
  get rest(): CallRest {
    const { unfinished, words, passed } = this;
    const from = Math.max(this.marks[0]?.words ?? passed.words, this.old.words);
    const repeats = words.slice(from, passed.words);
    if (unfinished === undefined) return { cutOff: undefined, repeats };
    const { start } = this.spans.at(-1)!;
    const stands = words.slice(start, Math.max(start, passed.words)).join(" ");
    return { cutOff: { id: unfinished.id, stands, shown: unfinished.text }, repeats };
  }

  private utterance({ id, start }: Span, final: boolean): CallUtterance {
    return {
      id,
      text: this.words.slice(start).join(" "),
      settled: Math.max(0, this.settled - start),
      final,
    };
  }

  private begin(start: number) {
    this.count += 1;
    this.spans.push({ id: `${this.callId}:${this.count}`, start });
    // A re-read reaches back a few utterances at most.
    if (this.spans.length > 8) this.spans.shift();
  }
}

/** 16 kHz mono PCM16, as a call takes it. */
const BYTES_PER_MS = 32;
const MOST_HELD_MS = 30_000;

export const pcmBytes = (ms: number) => ms * BYTES_PER_MS;
export const pcmMs = (bytes: number) => bytes / BYTES_PER_MS;

/** A piece of the microphone's audio, and when its last sound was made. */
export interface HeardAudio {
  readonly pcm: Uint8Array;
  readonly heardAt: number;
}

/** Audio nobody has turned into words yet, the newest 30 seconds of it. */
export class UnheardAudio {
  private pieces: HeardAudio[] = [];
  private bytes = 0;

  keepLast(bytes: number) {
    this.dropFirst(this.bytes - bytes);
  }

  /** Returns how much of the oldest had to go. */
  add(piece: HeardAudio) {
    this.pieces.push(piece);
    this.bytes += piece.pcm.length;
    return this.dropFirst(this.bytes - pcmBytes(MOST_HELD_MS));
  }

  dropFirst(bytes: number) {
    const dropped = Math.min(Math.max(0, bytes), this.bytes);
    let left = dropped;
    while (left > 0) {
      const { pcm, heardAt } = this.pieces[0]!;
      if (pcm.length > left) this.pieces[0] = { pcm: pcm.subarray(left), heardAt };
      else this.pieces.shift();
      left -= Math.min(pcm.length, left);
    }
    this.bytes -= dropped;
    return dropped;
  }

  take(): ReadonlyArray<HeardAudio> {
    const { pieces } = this;
    this.clear();
    return pieces;
  }

  clear() {
    this.pieces = [];
    this.bytes = 0;
  }
}

/** A clock that a change of the PC's time doesn't move. */
export const monotonicMs = () => performance.now();

export const keyOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** When the words of some audio were heard, which is before they come and before newer audio. */
export class WordTimes {
  private readonly pieces: Array<{ readonly from: number; readonly heardAt: number }> = [];
  /** The newest utterances as they were told. */
  private told: Array<{ readonly id: string; readonly key: string; readonly heardAt: number }> = [];

  add(from: number, heardAt: number) {
    this.pieces.push({ from, heardAt });
    // Words can still be taken back this far.
    while (this.pieces[1] !== undefined && this.pieces[1].from < from - MOST_HELD_MS) {
      this.pieces.shift();
    }
  }

  /** `toMs`: how much of the audio had been heard when the utterance became this. */
  of(utterance: { readonly id: string; readonly text: string }, toMs: number) {
    const { id } = utterance;
    const key = keyOf(utterance.text);
    const before = this.told.find((one) => one.id === id);
    const piece = this.pieces.findLast(({ from }) => from < toMs) ?? this.pieces[0];
    let heardAt = piece?.heardAt ?? monotonicMs();
    // The same words again, now that they can't change, are no newer.
    if (before?.key === key) heardAt = Math.min(heardAt, before.heardAt);
    this.told = [...this.told.filter((one) => one !== before).slice(-8), { id, key, heardAt }];
    return heardAt;
  }
}

/** From 0 to 1, on the scale the Mac measures talking over a reply by. */
export function loudness(pcm: Uint8Array): number {
  const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const count = pcm.byteLength >> 1;
  if (count === 0) return 0;
  let squares = 0;
  for (let at = 0; at < count; at += 1) squares += (samples.getInt16(at * 2, true) / 32_768) ** 2;
  return Math.min(1, Math.sqrt(squares / count) * 3.5);
}

const TALKING = 0.14;
const TALKING_MS = 120;

/** Tells the user talking over Tandem from a click or a cough: loud for about 120 ms in a row. */
export class TalkOver {
  private loudMs = 0;

  hears(level: number, ms: number): boolean {
    if (level < TALKING) {
      if (level < TALKING * 0.6) this.loudMs = 0;
      return false;
    }
    const before = this.loudMs;
    this.loudMs += ms;
    return before < TALKING_MS && this.loudMs >= TALKING_MS;
  }
}

/** The level of someone speaking, over the quiet a microphone's noise suppression leaves. */
export const HEARD = 0.04;
const HEARD_FOR_MS = 600;

/** Whether the user is heard right now, holding steady through the short gaps between words. */
export class HearingGate {
  private quietMs = HEARD_FOR_MS;

  hears(level: number, ms: number): boolean {
    this.quietMs = level > HEARD ? 0 : this.quietMs + ms;
    return this.quietMs < HEARD_FOR_MS;
  }
}

/** Speech recognition can turn noise into a lone dot or dash. */
export const isMeaningfulUtterance = (text: string) => /[^\s\p{P}]/u.test(text);
