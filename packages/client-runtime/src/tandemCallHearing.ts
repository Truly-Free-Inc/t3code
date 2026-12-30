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

/** Told within this, the call has every word, and before a first word there is this much to begin with. */
const TOLD_WITHIN_MS = 3_000;

/** A word is told before all of it was said, by less than this. */
const LONGEST_REST_MS = 600;

/** Words have shorter gaps than this in them. */
const PAUSED_MS = 150;
/** Less sound than this is no word. */
const SOUND_MS = 60;

/** The longest quiet between two moments of the call's audio. */
type PauseIn = (fromMs: number, toMs: number) => { readonly atMs: number; readonly forMs: number };

interface Span {
  readonly id: string;
  readonly start: number;
  /** How much audio the call had when it told the first word. */
  readonly firstMs: number;
  /** Its first word isn't in the audio after the utterance before it. */
  readonly isCut: boolean;
  /** Where it ended, once every word of it was settled. */
  end?: { readonly words: number; readonly ms: number } | undefined;
}

/** Cuts the call's running transcript into utterances. */
export class TandemCallWords {
  private words: ReadonlyArray<string> = [];
  private settled = 0;
  private readonly spans: Span[] = [];
  private count = 0;
  private audioMs = 0;
  /** How much audio the call had when a word last changed. That word may only have begun by then. */
  private changedMs = 0;
  private readonly callId: string;
  private readonly pauseIn: PauseIn;

  constructor(callId: string, pauseIn: PauseIn) {
    this.callId = callId;
    this.pauseIn = pauseIn;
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
    const changedAt = words.findIndex((word, at) => word !== before[at]);
    const same = changedAt === -1 ? words.length : changedAt;
    this.audioMs = audioMs;
    // Settling can still change how a word is written.
    if (
      words.length !== before.length ||
      words.some((word, at) => keyOf(word) !== keyOf(before[at]!))
    ) {
      this.changedMs = audioMs;
    }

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
      if (same < last.end.words) last.end = undefined;
      else if (words.length > last.end.words) this.begin(last.end.words);
      else return changed;
    }
    const now = spans.at(-1)!;
    const final = tail.length === 0 && words.length > now.start;
    if (final) now.end = { words: words.length, ms: this.pauseIn(this.changedMs, audioMs).atMs };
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

  /** Where the audio of what isn't finished begins. A finished utterance is in the audio before it. */
  get unfinishedFromMs() {
    const ended = this.spans.findLast(({ end }) => end !== undefined)?.end?.ms ?? 0;
    const from = this.unfinished === undefined ? this.audioMs : this.spans.at(-1)!.firstMs;
    return Math.max(ended, from - TOLD_WITHIN_MS);
  }

  /** Whether the audio from there on has all of it. */
  get isUnfinishedWhole() {
    return this.spans.at(-1)?.isCut !== true;
  }

  /** Where the audio that is in none of its words begins. */
  get untoldFromMs() {
    return this.pauseIn(this.changedMs, this.changedMs + LONGEST_REST_MS).atMs;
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
    // Finished while this word was being said: with only quiet since, its sound is before that end.
    const endMs = this.spans.at(-1)?.end?.ms;
    const isCut =
      endMs !== undefined &&
      this.pauseIn(endMs, this.audioMs).forMs >= this.audioMs - endMs - SOUND_MS;
    this.count += 1;
    this.spans.push({ id: `${this.callId}:${this.count}`, start, firstMs: this.audioMs, isCut });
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

  /** Where the longest quiet between two places in it begins, or the first of them if nobody paused. */
  pauseIn(from: number, to: number) {
    const all = new Uint8Array(this.bytes);
    let end = 0;
    for (const { pcm } of this.pieces) {
      all.set(pcm, end);
      end += pcm.length;
    }
    const step = pcmBytes(20);
    const levels: number[] = [];
    for (let at = from; at + step <= Math.min(to, end); at += step) {
      levels.push(loudness(all.subarray(at, at + step)));
    }
    // A noisy room is never quiet, only quieter than speech.
    const quiet = Math.max(HEARD, Math.min(...levels) * 1.5);
    let longest = { at: 0, steps: 0 };
    let steps = 0;
    levels.forEach((level, index) => {
      steps = level <= quiet ? steps + 1 : 0;
      if (steps > longest.steps) longest = { at: index + 1 - steps, steps };
    });
    const bytes = longest.steps * step;
    return { at: bytes < pcmBytes(PAUSED_MS) ? from : from + longest.at * step, bytes };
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

const keyOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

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
