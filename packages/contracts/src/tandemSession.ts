// The Tandem live session (docs/internals/26_tandem-turns-redesign.md): its bubble board, what the
// orchestrator may decide, approvals, and where things go on screen.
import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/** Who decides now: the cluster call, the user's subscription, or today's Tandem thread. */
export const TandemSessionPath = Schema.Literals(["call", "fallback", "thread"]);
export type TandemSessionPath = typeof TandemSessionPath.Type;

/** `sleeping` still streams audio, only to hear the user come back; `off` closes the microphone. */
export const TandemListeningState = Schema.Literals(["listening", "sleeping", "off"]);
export type TandemListeningState = typeof TandemListeningState.Type;

/** What makes a step irreversible. */
export const TandemIrreversibleAction = Schema.Literals(["send", "delete", "buy", "change-access"]);
export type TandemIrreversibleAction = typeof TandemIrreversibleAction.Type;

/** A clear, finished instruction approves by itself; otherwise the user says yes to the bubble. */
export const TandemApprovalVia = Schema.Literals(["instruction", "spoken-yes"]);
export type TandemApprovalVia = typeof TandemApprovalVia.Type;

export const TandemApproval = Schema.Struct({
  id: Schema.String,
  bubbleId: Schema.String,
  /** Goes up whenever `action`, `what` or `to` changes. A yes approves the version on screen then. */
  version: Schema.Int,
  action: TandemIrreversibleAction,
  /** Exactly what: the message text, the file, the item and price. */
  what: Schema.String,
  /** To whom or what, such as "Sam Rivera (Slack DM)". */
  to: Schema.String,
  approved: Schema.optionalKey(Schema.Struct({ version: Schema.Int, via: TandemApprovalVia })),
});
export type TandemApproval = typeof TandemApproval.Type;

/** `promoted` bubbles are normal threads now; popped and merged ones leave the board. */
export const TandemBubbleState = Schema.Literals([
  "preparing",
  "waiting",
  "driving",
  "landed",
  "promoted",
]);
export type TandemBubbleState = typeof TandemBubbleState.Type;

export const TandemBubble = Schema.Struct({
  id: Schema.String,
  /** One line, written by the orchestrator. */
  goal: Schema.String,
  /** One or two words for the pill, such as "Checking Stripe". */
  status: Schema.String,
  state: TandemBubbleState,
  activity: Schema.optionalKey(Schema.String),
  /** Null until its thread starts. */
  threadId: Schema.NullOr(ThreadId),
  findings: Schema.Array(Schema.String),
  /** The next step in words, while it prepares or waits for the screen. */
  next: Schema.optionalKey(Schema.String),
  approval: Schema.optionalKey(TandemApproval),
  /** Its ledger task, once it is a long job. */
  taskId: Schema.optionalKey(Schema.String),
  startedAt: Schema.String,
});
export type TandemBubble = typeof TandemBubble.Type;

/** The queue serves corrections first, then approved actions, then the rest in order. */
export const TandemQueueKind = Schema.Literals(["correction", "approved", "other"]);
export type TandemQueueKind = typeof TandemQueueKind.Type;

/** The live session as every client shows it. It never carries the transcript. */
export const TandemBoard = Schema.Struct({
  revision: Schema.Int,
  path: TandemSessionPath,
  listening: TandemListeningState,
  bubbles: Schema.Array(TandemBubble),
  queue: Schema.Array(Schema.Struct({ bubbleId: Schema.String, kind: TandemQueueKind })),
  /** The bubble that holds the screen. */
  driving: Schema.NullOr(Schema.String),
});
export type TandemBoard = typeof TandemBoard.Type;

/** One line of the session log: a bubble that left the board. No transcript. */
export const TandemSessionLogEntry = Schema.Struct({
  at: Schema.String,
  bubbleId: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  goal: Schema.String,
  outcome: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("popped"), why: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("merged"), into: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("promoted") }),
  ]),
});
export type TandemSessionLogEntry = typeof TandemSessionLogEntry.Type;

/** The bubble's `status` while it works, for the pill, which has room for about 15 characters. */
const TandemStatusLabel = Schema.optionalKey(Schema.String);

const TandemIrreversibleStep = Schema.Struct({
  action: TandemIrreversibleAction,
  what: Schema.String,
  to: Schema.String,
});

const TandemClearStep = Schema.Struct({
  ...TandemIrreversibleStep.fields,
  /** The user's own words that asked for it. Words from before Stop, or already acted on, ask for none. */
  words: Schema.optionalKey(Schema.String),
});

/** A bubble starts as soon as both are filled. */
export const TandemIntentSlip = Schema.Struct({
  action: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Schema.String),
  status: TandemStatusLabel,
  /** As on `start`. */
  clear: Schema.optionalKey(TandemClearStep),
});
export type TandemIntentSlip = typeof TandemIntentSlip.Type;

/**
 * What the orchestrator can decide, on the call and on the fallback. A newer decision about the
 * same bubble replaces the older one.
 */
export const TandemAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("start"),
    goal: Schema.String,
    status: TandemStatusLabel,
    /** The step that can't be undone which the instruction clearly and completely asked for. */
    clear: Schema.optionalKey(TandemClearStep),
  }),
  /** Reaches the bubble at its next safe step. */
  Schema.Struct({
    kind: Schema.Literal("add"),
    bubbleId: Schema.String,
    text: Schema.String,
    status: TandemStatusLabel,
  }),
  /** Cancels what the bubble is doing and restarts it with the correction. */
  Schema.Struct({
    kind: Schema.Literal("steer"),
    bubbleId: Schema.String,
    text: Schema.String,
    status: TandemStatusLabel,
  }),
  Schema.Struct({ kind: Schema.Literal("merge"), from: Schema.String, into: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("pop"),
    bubbleId: Schema.String,
    why: Schema.optionalKey(Schema.String),
  }),
  /** Makes the bubble a normal thread the user keeps. One way. */
  Schema.Struct({ kind: Schema.Literal("promote"), bubbleId: Schema.String }),
  /** Shows or updates the approval bubble, for when it is unsure the user wants the step. */
  Schema.Struct({
    kind: Schema.Literal("approve"),
    bubbleId: Schema.String,
    ...TandemIrreversibleStep.fields,
  }),
  /** After `approve` in the same decision, a clear instruction for a bubble that already works. */
  Schema.Struct({
    kind: Schema.Literal("approved"),
    bubbleId: Schema.String,
    via: TandemApprovalVia,
    /** The words that asked for it or said yes, which also tell what was on screen at that moment. */
    words: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("reply"),
    text: Schema.String,
    /** Clears the replies and callouts of the subject before. */
    subjectChanged: Schema.optionalKey(Schema.Boolean),
    /**
     * Only from a call that knew which of its replies wait to be said: this one holds all that they
     * said, so they aren't said any more. Without it a reply can be just an addition to them.
     */
    complete: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("clear_cards"),
    cardIds: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({ kind: Schema.Literal("listen"), state: TandemListeningState }),
  Schema.Struct({ kind: Schema.Literal("ignore") }),
  Schema.Struct({ kind: Schema.Literal("keep") }),
]);
export type TandemAction = typeof TandemAction.Type;
export type TandemActionKind = TandemAction["kind"];

/** The words a decision used, so a later rewrite of one of them asks for a new decision. */
export const TandemHeard = Schema.Struct({
  /** The transcript revision it read. */
  rev: Schema.Int,
  /** How many settled words it had. */
  settled: Schema.Int,
  /** It also used words that can still change, so nothing irreversible may rest on it. */
  tentative: Schema.Boolean,
  /**
   * Where in the call's audio the last word it rests on ends, for matching a yes to what was on
   * screen: in "yes, and also check Stripe", the end of the yes.
   */
  audioMs: Schema.Int,
});
export type TandemHeard = typeof TandemHeard.Type;

/** What the cluster spent on one decision, for the timings only. An older cluster sends none. */
export const TandemDecisionTiming = Schema.Struct({
  /** The decision engine, and the model that writes the decision. */
  deMs: Schema.optionalKey(Schema.Number),
  writerMs: Schema.optionalKey(Schema.Number),
  fastPath: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(Schema.String),
});
export type TandemDecisionTiming = typeof TandemDecisionTiming.Type;

export const TandemDecision = Schema.Struct({
  id: Schema.String,
  heard: TandemHeard,
  actions: Schema.Array(TandemAction),
  slip: Schema.optionalKey(TandemIntentSlip),
  timing: Schema.optionalKey(TandemDecisionTiming),
});
export type TandemDecision = typeof TandemDecision.Type;

/** A rectangle in global points, as the `tandem_*` window and element tools report them. */
export const TandemRect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type TandemRect = typeof TandemRect.Type;

/** What a card sits beside. The helper keeps it there as the target moves. */
export const TandemAnchor = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("element"),
    elementId: Schema.String,
    windowId: Schema.Int,
    /** Where it was when anchored, for when the element can no longer be read. */
    rect: TandemRect,
  }),
  /** `rect` is the spot inside the window, when one was found by sight. */
  Schema.Struct({
    kind: Schema.Literal("window"),
    windowId: Schema.Int,
    rect: Schema.optionalKey(TandemRect),
  }),
  /** Nothing on screen matches: near the cursor, covering nothing the user is working on. */
  Schema.Struct({ kind: Schema.Literal("cursor") }),
]);
export type TandemAnchor = typeof TandemAnchor.Type;

export const TandemCardKind = Schema.Literals([
  "status",
  "answer",
  "approval",
  "notice",
  "transcript",
  "board",
]);
export type TandemCardKind = typeof TandemCardKind.Type;

/** Anything the session puts on screen. Sending an id again updates that card in place. */
export const TandemCard = Schema.Struct({
  id: Schema.String,
  kind: TandemCardKind,
  bubbleId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  anchor: TandemAnchor,
  approval: Schema.optionalKey(TandemApproval),
});
export type TandemCard = typeof TandemCard.Type;

/** What became of a card's target. The session decides what the bubble does about it. */
export const TandemTargetState = Schema.Literals([
  "visible",
  "covered",
  "scrolled-away",
  "closed",
  "crashed",
]);
export type TandemTargetState = typeof TandemTargetState.Type;

/** Server to helper, on its request lane. `cancel-act` must be read while an `act` runs. */
export const TandemSessionHelperOp = Schema.Union([
  Schema.Struct({ op: Schema.Literal("card"), card: TandemCard }),
  Schema.Struct({ op: Schema.Literal("ink-clear") }),
  Schema.Struct({ op: Schema.Literal("card-clear"), cardId: Schema.String }),
  Schema.Struct({ op: Schema.Literal("cancel-act"), reason: Schema.String }),
]);
export type TandemSessionHelperOp = typeof TandemSessionHelperOp.Type;

/** Helper to server. `at` is the helper's monotonic clock in ms. */
/**
 * A spoken reply with this turn is over: played out, cut off, or it could not play. Without a turn,
 * the user talked while the player had no reply, as the next can still be on its way there.
 */
export const TandemReplyOver = Schema.Struct({
  event: Schema.Literal("reply-over"),
  turn: Schema.optionalKey(Schema.Int),
  /** What cut it off: Stop, or the user talking, typing or closing the pill. */
  cut: Schema.optionalKey(Schema.Literals(["stop", "user"])),
});
export type TandemReplyOver = typeof TandemReplyOver.Type;

export const TandemSessionHelperEvent = Schema.Union([
  Schema.Struct({ event: Schema.Literal("clear-overlays") }),
  Schema.Struct({
    event: Schema.Literal("reader-action"),
    cardId: Schema.String,
    action: Schema.String,
  }),
  Schema.Struct({ event: Schema.Literal("reader-dismissed"), cardId: Schema.String }),
  Schema.Struct({ event: Schema.Literal("ink-visibility"), visible: Schema.Boolean }),
  /** A card, or a new version of an approval, is on screen. */
  Schema.Struct({
    event: Schema.Literal("card-shown"),
    cardId: Schema.String,
    approvalVersion: Schema.optionalKey(Schema.Int),
    at: Schema.Number,
  }),
  Schema.Struct({
    event: Schema.Literal("card-target"),
    cardId: Schema.String,
    state: TandemTargetState,
    app: Schema.optionalKey(Schema.String),
    at: Schema.Number,
  }),
]);
export type TandemSessionHelperEvent = typeof TandemSessionHelperEvent.Type;

/** Local diagnosis. Neither evidence nor the repair brief has a free-text field. */
export const TandemHealthAnomaly = Schema.Literals([
  "helper-crash",
  "helper-loop",
  "microphone-rebuild",
  "dropped-buffers",
  "duplicate-launch",
  "repeat-reply",
  "ignore-only",
  "call-drop",
]);
export const TandemHealthReport = Schema.Struct({
  anomalies: Schema.Array(TandemHealthAnomaly),
  bubbleExits: Schema.Int,
});
export type TandemHealthReport = typeof TandemHealthReport.Type;
export const TandemSelfDiagnoseInput = Schema.Struct({
  repair: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
      description: "Most bubbles to return. Default 15.",
    }),
  ),
  windowMinutes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })).annotate({
      description: "How far back bubbles go. Default 15. The timeline never goes past 15.",
    }),
  ),
});
export const TandemRepairState = Schema.Struct({
  report: TandemHealthReport,
  breaker: Schema.Literals(["ready", "running", "cooldown", "halted"]),
  failures: Schema.Int,
  launched: Schema.Boolean,
});
export type TandemRepairState = typeof TandemRepairState.Type;

const Ms = Schema.Number;
const TandemToolTiming = Schema.Struct({
  tool: Schema.String,
  status: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  /** Up to now while it runs. */
  durationMs: Schema.NullOr(Ms),
  display: Schema.optionalKey(Schema.Int),
  /** A code, never the message. */
  error: Schema.optionalKey(Schema.String),
});

/**
 * One bubble's time. `totalMs` runs from the user's last word (from the launch or first turn where
 * that is not known) and leaves out the time between turns, when nothing ran. It is the sum of
 * `speechToDecisionMs`, `launchMs`, `toolTotalMs` and `modelMs`.
 */
export const TandemBubbleTiming = Schema.Struct({
  /** Its id on the board; null for one from before the server started. */
  bubbleId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  title: Schema.String,
  /** As on the board; `gone` once it left that. */
  state: Schema.Literals([...TandemBubbleState.literals, "gone"]),
  /** How it or its last turn ended; null while it works. */
  outcome: Schema.NullOr(Schema.String),
  /** Provider and model of the bubble's latest run, when recorded. */
  provider: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  totalMs: Ms,
  /** From the last word to the decision. `decisionMs` is the part the decision source took. */
  speechToDecisionMs: Schema.optionalKey(Ms),
  decisionMs: Schema.optionalKey(Ms),
  decisionSource: Schema.optionalKey(Schema.Literals(["call", "fallback"])),
  timing: Schema.optionalKey(TandemDecisionTiming),
  /** From the decision to the goal reaching the bubble's agent, its first screenshot included. */
  launchMs: Schema.optionalKey(Ms),
  turn0CaptureMs: Schema.optionalKey(Ms),
  standbyHit: Schema.optionalKey(Schema.Boolean),
  turn0FrameAttached: Schema.optionalKey(Schema.Boolean),
  turn0Display: Schema.optionalKey(Schema.Int),
  /** From the start of `totalMs`, and from its first turn, to its first tool call. */
  firstStepMs: Schema.optionalKey(Ms),
  firstToolMs: Schema.optionalKey(Ms),
  /** Time with a tool at work, so calls side by side count once. */
  toolTotalMs: Ms,
  /** The rest: the model and its provider. */
  modelMs: Ms,
  /** From the voice starting on its first spoken reply to the first sound. */
  ttsFirstSoundMs: Schema.optionalKey(Ms),
  toolCallCount: Schema.Int,
  /** In order; the newest ones of a long bubble. */
  toolCalls: Schema.Array(TandemToolTiming),
});
export type TandemBubbleTiming = typeof TandemBubbleTiming.Type;

const Spread = Schema.Struct({
  count: Schema.Int,
  p50: Schema.NullOr(Ms),
  p95: Schema.NullOr(Ms),
});

/** What Tandem did and how long each part took. No words, audio or card text. */
export const TandemSelfObservation = Schema.Struct({
  liveState: Schema.Struct({
    /** The microphone is open. */
    sessionActive: Schema.Boolean,
    path: TandemSessionPath,
    listening: TandemListeningState,
    voiceEngine: Schema.NullOr(Schema.String),
    /** As last reported; null when the microphone never was. */
    mic: Schema.NullOr(
      Schema.Struct({
        inputKind: Schema.optionalKey(Schema.String),
        outputKind: Schema.optionalKey(Schema.String),
        cancelsEcho: Schema.optionalKey(Schema.Boolean),
        bargeInEnabled: Schema.optionalKey(Schema.Boolean),
        droppedBuffers: Schema.optionalKey(Schema.Int),
        echoFallbackReason: Schema.optionalKey(Schema.String),
      }),
    ),
    activeCallId: Schema.NullOr(Schema.String),
    standbyReady: Schema.Boolean,
    board: Schema.Array(
      Schema.Struct({
        bubbleId: Schema.String,
        threadId: Schema.NullOr(ThreadId),
        goal: Schema.String,
        state: TandemBubbleState,
        status: Schema.String,
        hasPendingApproval: Schema.Boolean,
      }),
    ),
    visibleCards: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        kind: TandemCardKind,
        bubbleId: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  /** Newest first. */
  recentBubbles: Schema.Array(TandemBubbleTiming),
  timingSummary: Schema.Struct({
    decisionMs: Spread,
    sinceSpeechMs: Spread,
    launchMs: Spread,
    firstStepMs: Spread,
    bubbleDurationMs: Spread,
    ttsFirstSoundMs: Spread,
    clusterDeMs: Spread,
    clusterWriterMs: Spread,
    callDrops: Schema.Int,
    bargeInCuts: Schema.Int,
    noiseResumed: Schema.Int,
    ttsFailures: Schema.Int,
    standbyHits: Schema.Int,
    turn0Attached: Schema.Int,
  }),
  /** Telemetry events, newest last. */
  recentTimeline: Schema.Array(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  ),
});
export type TandemSelfObservation = typeof TandemSelfObservation.Type;

export const TandemSelfDiagnoseResult = Schema.Struct({
  ...TandemRepairState.fields,
  ...TandemSelfObservation.fields,
});
