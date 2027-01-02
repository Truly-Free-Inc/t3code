// Tandem's pill, cards and microphone where the desktop app has them instead of the desktop helper: on
// Windows, whose helper has no windows of its own and no sound. Newline-delimited JSON over its own pair of file descriptors.
import * as Schema from "effect/Schema";

import { TandemCursorStyle } from "./desktopControl.ts";
import { TandemCallClientFrame, TandemCallRefusal } from "./tandemCall.ts";
import {
  TandemCard,
  TandemListeningState,
  TandemReplyOver,
  TandemSessionHelperEvent,
} from "./tandemSession.ts";

/** A gesture made with the Control key alone (native/desktop-control-win/src/gesture.rs). */
export const TandemControlKey = Schema.Literals([
  /** The second press began, which is a hold or a double press. */
  "pressed",
  /** It was neither. */
  "abandoned",
  "double-press",
  "hold",
  "hold-ended",
]);
export type TandemControlKey = typeof TandemControlKey.Type;

/** One line about the cluster call, whose connection the app holds, or its microphone. */
export const TandemCallLine = Schema.Union([
  /** What the session decided about a microphone that is on. It never turns one on. */
  Schema.Struct({ microphone: TandemListeningState }),
  Schema.Struct({
    /** The token opens the connection, and goes no further than the app's main process. */
    connect: Schema.Struct({
      callId: Schema.String,
      endpoint: Schema.String,
      token: Schema.String,
    }),
  }),
  /** What was heard so far, and any call, were another account's. */
  Schema.Struct({ accountChanged: Schema.Literal(true) }),
  /** There is no call for now. */
  Schema.Struct({ refused: TandemCallRefusal }),
  Schema.Struct({ callId: Schema.String, hello: TandemCallClientFrame }),
  /** Not yet: the fallback still decides on earlier words. */
  Schema.Struct({ callId: Schema.String, stay: Schema.Literal(true) }),
  Schema.Struct({ callId: Schema.String, frame: TandemCallClientFrame }),
  Schema.Struct({ callId: Schema.String, close: Schema.Literal(true) }),
]);
export type TandemCallLine = typeof TandemCallLine.Type;

export const TandemInkMark = Schema.Struct({
  id: Schema.Int,
  shape: Schema.String,
  points: Schema.Array(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  radius: Schema.optional(Schema.Number),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  text: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  fill: Schema.optional(Schema.String),
  background: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  start: Schema.optional(Schema.Number),
  end: Schema.optional(Schema.Number),
  stroke: Schema.optional(Schema.Number),
  size: Schema.optional(Schema.Number),
  textStyle: Schema.optional(Schema.String),
  font: Schema.optional(Schema.String),
  bold: Schema.optional(Schema.Boolean),
  outline: Schema.optional(Schema.Boolean),
  wrap: Schema.optional(Schema.Number),
  corner: Schema.optional(Schema.Number),
});
export type TandemInkMark = typeof TandemInkMark.Type;
export const TandemInkChange = Schema.Union([
  Schema.Struct({ op: Schema.Literal("ink"), mark: TandemInkMark }),
  Schema.Struct({
    op: Schema.Literal("ink-clear"),
    id: Schema.optional(Schema.Int),
    name: Schema.optional(Schema.String),
  }),
]);
export type TandemInkChange = typeof TandemInkChange.Type;

// Only data reaches the overlay. The server reduces actions to a URL or spoken suggestion.
const ReaderProps = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
  tone: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Schema.String),
  say: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  submitLabel: Schema.optionalKey(Schema.String),
  omitted: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  items: Schema.optionalKey(Schema.Array(Schema.String)),
  columns: Schema.optionalKey(Schema.Array(Schema.String)),
  options: Schema.optionalKey(Schema.Array(Schema.String)),
  rows: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
  values: Schema.optionalKey(Schema.Array(Schema.Number)),
  ordered: Schema.optionalKey(Schema.Boolean),
  required: Schema.optionalKey(Schema.Boolean),
});

export interface TandemReaderBlock {
  readonly kind: string;
  readonly props: typeof ReaderProps.Type;
  readonly children?: readonly TandemReaderBlock[];
}
const TandemReaderBlock: Schema.Codec<TandemReaderBlock> = Schema.Struct({
  kind: Schema.String,
  props: ReaderProps,
  children: Schema.optionalKey(Schema.Array(Schema.suspend(() => TandemReaderBlock))),
});

/** The helper's ops of the same names (docs/internals/19_desktop-control.md#helper-contract). */
export const TandemSurfaceOp = Schema.Union([
  TandemInkChange,
  Schema.Struct({ op: Schema.Literal("ink-info") }),
  Schema.Struct({ op: Schema.Literal("cursor"), style: TandemCursorStyle, color: Schema.String }),
  /** The live session begins or ends, and the pill with it. */
  Schema.Struct({ op: Schema.Literal("voice"), session: Schema.Boolean }),
  /** The desktop helper ended, and with it what the server knew of the call and the cards. */
  Schema.Struct({ op: Schema.Literal("helper-gone") }),
  Schema.Struct({
    op: Schema.Literal("session-pill"),
    asking: Schema.Boolean,
  }),
  Schema.Struct({ op: Schema.Literal("status"), working: Schema.Boolean, text: Schema.String }),
  Schema.Struct({ op: Schema.Literal("card"), card: TandemCard }),
  Schema.Struct({ op: Schema.Literal("card-clear"), cardId: Schema.String }),
  /** Empty `text` closes it. */
  Schema.Struct({
    op: Schema.Literal("reader"),
    cardId: Schema.optionalKey(Schema.String),
    title: Schema.String,
    text: Schema.String,
    html: Schema.optionalKey(Schema.String),
    width: Schema.optionalKey(Schema.Int),
    height: Schema.optionalKey(Schema.Int),
    leadIn: Schema.optionalKey(Schema.String),
    blocks: Schema.optionalKey(Schema.Array(TandemReaderBlock)),
  }),
  /** In one, so that no word is taken between the microphone going on and falling asleep. */
  Schema.Struct({
    op: Schema.Literal("listening"),
    on: Schema.Boolean,
    sleeping: Schema.Boolean,
  }),
  Schema.Struct({ op: Schema.Literal("control-key"), action: TandemControlKey }),
  Schema.Struct({ op: Schema.Literal("call"), line: TandemCallLine }),
  /** Whether this server can turn `local-audio` into words, which takes a downloaded model. */
  Schema.Struct({ op: Schema.Literal("local-hearing"), ready: Schema.Boolean }),
  /**
   * All the words of one stream of `local-audio` so far, which are in its first `audioMs`. Nothing
   * follows `done`.
   */
  Schema.Struct({
    op: Schema.Literal("local-words"),
    stream: Schema.Int,
    text: Schema.String,
    audioMs: Schema.Number,
    done: Schema.Boolean,
  }),
  /** Queues 16-bit mono PCM on the speaker; `first` cuts off what it was saying. */
  Schema.Struct({
    op: Schema.Literal("play"),
    pcm: Schema.Uint8ArrayFromBase64,
    rate: Schema.Number,
    first: Schema.Boolean,
    /** With `first`: names the reply for `reply-end` and `reply-over`. */
    turn: Schema.optionalKey(Schema.Int),
  }),
  /** Nothing more of this reply comes; `cut` also silences it. A `reply-over` always follows. */
  Schema.Struct({
    op: Schema.Literal("reply-signal"),
    turn: Schema.Int,
    intent: Schema.Literals(["prepare", "user", "backchannel", "stop", "discard"]),
  }),
  Schema.Struct({ op: Schema.Literal("reply-end"), turn: Schema.Int, cut: Schema.Boolean }),
  /** Opens the pill's composer. */
  Schema.Struct({ op: Schema.Literal("launcher") }),
  /** The agent has the pointer, so its clicks must go to what is under the pill. */
  Schema.Struct({ op: Schema.Literal("pointer-passthrough"), on: Schema.Boolean }),
  /** The agent types, so the keyboard goes to the user's app while the user types to Tandem. */
  Schema.Struct({ op: Schema.Literal("keyboard-passthrough"), on: Schema.Boolean }),
]);
export type TandemSurfaceOp = typeof TandemSurfaceOp.Type;

export const TandemSurfaceRequest = Schema.Struct({ id: Schema.Int, request: TandemSurfaceOp });
export type TandemSurfaceRequest = typeof TandemSurfaceRequest.Type;

export const TandemSurfaceReply = Schema.Struct({
  id: Schema.Int,
  ok: Schema.Boolean,
  ink: Schema.optionalKey(Schema.Array(TandemInkMark)),
  /** Why not, in words for the agent and the user. */
  error: Schema.optionalKey(Schema.String),
  /** For `listening`: what the microphone does now. */
  listening: Schema.optionalKey(Schema.Boolean),
});
export type TandemSurfaceReply = typeof TandemSurfaceReply.Type;

/** Which words of the cluster call an utterance is; `settled` of its words can no longer change. */
export const HeardByCall = Schema.Struct({
  callId: Schema.String,
  /** The version of the transcript, which the call's decisions name. */
  rev: Schema.Int,
  settled: Schema.Int,
  audioMs: Schema.Int,
  /**
   * For each word: where it starts and ends in the call's audio, and how long ago it ended, in ms.
   * Null for one the call gave no time for.
   */
  words: Schema.optionalKey(
    Schema.Array(Schema.NullOr(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]))),
  ),
});
export type HeardByCall = typeof HeardByCall.Type;

const deviceKind = Schema.Literals([
  "built-in",
  "bluetooth",
  "usb",
  "virtual",
  "iphone",
  "other",
  "default",
]);
export const TandemAudioEvent = Schema.Union([
  Schema.Struct({
    event: Schema.Literal("microphone"),
    atMs: Schema.optionalKey(Schema.Int),
    rebuilt: Schema.optionalKey(Schema.Boolean),
    droppedBuffers: Schema.optionalKey(Schema.Int),
    cancelsEcho: Schema.optionalKey(Schema.Boolean),
    bargeInEnabled: Schema.optionalKey(Schema.Boolean),
    inputKind: Schema.optionalKey(deviceKind),
    outputKind: Schema.optionalKey(deviceKind),
    echoFallbackReason: Schema.optionalKey(
      Schema.Literals(["none", "unavailable", "not-requested", "device-pair", "engine-failed"]),
    ),
  }),
  Schema.Struct({
    event: Schema.Literal("audio-state"),
    turn: Schema.Int,
    atMs: Schema.Int,
    playbackStartedMs: Schema.optionalKey(Schema.Int),
    firstSoundMs: Schema.optionalKey(Schema.Int),
    speechDetectedMs: Schema.optionalKey(Schema.Int),
    duckedMs: Schema.optionalKey(Schema.Int),
    cutLatencyMs: Schema.optionalKey(Schema.Int),
    cutOrResumed: Schema.Literals([
      "started",
      "candidate",
      "ducked",
      "resumed",
      "cut",
      "completed",
    ]),
    cutReason: Schema.optionalKey(
      Schema.Literals(["barge-in", "backchannel-resumed", "noise-resumed", "stop", "completed"]),
    ),
  }),
]);
export type TandemAudioEvent = typeof TandemAudioEvent.Type;

export const TandemSurfaceEvent = Schema.Union([
  TandemAudioEvent,
  Schema.Struct({ event: Schema.Literal("listening"), state: TandemListeningState }),
  Schema.Struct({ event: Schema.Literal("opened") }),
  Schema.Struct({ event: Schema.Literal("closed") }),
  Schema.Struct({
    event: Schema.Literal("prompt"),
    text: Schema.String,
    /** Counts the user's requests. */
    generation: Schema.Int,
  }),
  /** All of an utterance so far, or once it is finished. */
  Schema.Struct({
    event: Schema.Literals(["transcript", "utterance"]),
    id: Schema.String,
    text: Schema.String,
    /** How long ago the microphone heard the last of these words, as recognition runs behind. */
    quietMs: Schema.Number,
    /** Some of it was said before the last `accountChanged` line. */
    otherAccount: Schema.optionalKey(Schema.Boolean),
    /** Absent when it was heard on this PC, where an utterance is finished once. */
    call: Schema.optionalKey(HeardByCall),
  }),
  /** 16 kHz mono PCM16 to hear on this PC. A new number begins a new stream of it. */
  Schema.Struct({
    event: Schema.Literal("local-audio"),
    stream: Schema.Int,
    pcm: Schema.Uint8ArrayFromBase64,
  }),
  /** No more audio is coming: `finish` wants its last words, and otherwise nobody wants any. */
  Schema.Struct({
    event: Schema.Literal("local-end"),
    stream: Schema.Int,
    finish: Schema.Boolean,
  }),
  /** The helper's event of the same name (`HelperCall` in the server's TandemCallSource.ts). */
  Schema.Struct({
    event: Schema.Literal("call"),
    callId: Schema.optionalKey(Schema.String),
    state: Schema.optionalKey(Schema.Literals(["wanted", "idle", "live", "ended"])),
    reason: Schema.optionalKey(Schema.String),
    frame: Schema.optionalKey(Schema.Unknown),
  }),
  /** The pill's Stop. */
  Schema.Struct({ event: Schema.Literal("stop") }),
  TandemReplyOver,
  TandemSessionHelperEvent,
]);
export type TandemSurfaceEvent = typeof TandemSurfaceEvent.Type;

export const TandemSurfaceLine = Schema.Union([TandemSurfaceReply, TandemSurfaceEvent]);
export type TandemSurfaceLine = typeof TandemSurfaceLine.Type;
