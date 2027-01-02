/**
 * What Tandem can say of itself: what it does now, its latest bubbles with the time of every part,
 * and its telemetry timeline (docs/internals/28_tandem-self-improvement.md). Everything here comes
 * from fields with no words in them, except a bubble's goal and status, which clients show too.
 */
import type {
  TandemBoard,
  TandemBubble,
  TandemBubbleTiming,
  TandemSelfObservation,
} from "@t3tools/contracts/tandemSession";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BubbleActivity from "../orchestration-v2/bubbleActivity.ts";
import { ACTIVE_RUN_STATUSES } from "../orchestration-v2/ThreadManagementService.ts";
import { TandemTelemetry } from "../telemetry/TandemTelemetry.ts";
import { asksUser, isOwned } from "./TandemBoard.ts";
import type { BubbleLaunch } from "./TandemBubbles.ts";
import { TandemSession } from "./TandemSession.ts";

const DEFAULT_LIMIT = 15;
const DEFAULT_MINUTES = 15;
const TIMELINE_EVENTS = 60;
/** A bubble can make hundreds of calls, and a model reads all of this. */
const TOOL_CALLS = 60;

type Event = TandemSelfObservation["recentTimeline"][number];
type Span = readonly [from: number, to: number];

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  ),
);
const isActive = (status: string) =>
  (ACTIVE_RUN_STATUSES as ReadonlyArray<string>).includes(status);
const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
const millis = (at: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(at));
const short = (text: string) => text.slice(0, 80);
const defined = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [Key in keyof T]: Exclude<T[Key], undefined>;
  };

/** The spans without what they share, in order. */
const joined = (spans: ReadonlyArray<Span>): ReadonlyArray<Span> => {
  const all: Array<Span> = [];
  for (const [from, to] of spans.toSorted((a, b) => a[0] - b[0])) {
    const last = all.at(-1);
    if (last !== undefined && from <= last[1])
      all[all.length - 1] = [last[0], Math.max(last[1], to)];
    else if (to >= from) all.push([from, to]);
  }
  return all;
};
const lengthOf = (spans: ReadonlyArray<Span>) =>
  joined(spans).reduce((sum, [from, to]) => sum + (to - from), 0);

/** A code such as `capability_denied` in what a failed call answered. A message never matches. */
const codeIn = (failure: string) =>
  /\\*"(?:code|_tag)\\*"\s*:\s*\\*"([A-Za-z][A-Za-z_-]{2,48})\\*"/.exec(failure)?.[1];

type Tool = BubbleActivity.BubbleActivity["tools"][number];
const toolTiming = (tool: Tool, now: number) => {
  const own = resolveT3McpToolId(tool.toolName);
  const from = tool.startedAt === null ? undefined : millis(tool.startedAt);
  const to =
    tool.completedAt !== null
      ? millis(tool.completedAt)
      : tool.status === "running" || tool.status === "waiting" || tool.status === "pending"
        ? now
        : undefined;
  const span: Span | undefined =
    from === undefined || to === undefined ? undefined : [from, Math.max(from, to)];
  const error =
    tool.status !== "failed"
      ? undefined
      : typeof tool.exitCode === "number"
        ? `exit_${tool.exitCode}`
        : // Another server's answer has no codes that are known to be just that.
          ((own !== null && tool.failure !== null ? codeIn(tool.failure) : undefined) ?? "failed");
  return {
    span,
    timing: {
      tool: short(own ?? tool.toolName ?? tool.type),
      status: tool.status,
      startedAt: tool.startedAt,
      durationMs: span === undefined ? null : span[1] - span[0],
      ...(Number.isSafeInteger(tool.display) ? { display: tool.display as number } : {}),
      ...(error === undefined ? {} : { error }),
    },
  };
};

const timingOf = (
  { threadId, title, runs, tools }: BubbleActivity.BubbleActivity,
  now: number,
  launch: BubbleLaunch | undefined,
  onBoard: TandemBubble | undefined,
  ended: ReadonlyMap<string, string>,
): TandemBubbleTiming => {
  const turns = runs.map(({ status, requestedAt, completedAt }): Span => {
    const from = millis(requestedAt);
    return [from, completedAt !== null ? millis(completedAt) : isActive(status) ? now : from];
  });
  const firstTurn = Math.min(...turns.map(([from]) => from));
  const { cost } = launch ?? {};
  const launched = launch && launch.at + launch.launchMs;
  const start = launch === undefined ? firstTurn : launch.at - (cost?.sinceSpeechMs ?? 0);
  const spent = joined([...(launched === undefined ? [] : [[start, launched] as const]), ...turns]);
  const calls = tools.map((tool) => toolTiming(tool, now));
  const began = calls.flatMap(({ span }) => (span === undefined ? [] : [span[0]]));
  const firstCall = began.length === 0 ? undefined : Math.min(...began);
  // What a command left running does after its turn is nobody's wait.
  const toolTotalMs = lengthOf(
    calls.flatMap(({ span }) =>
      span === undefined
        ? []
        : spent.flatMap(([from, to]): ReadonlyArray<Span> => {
            const clipped: Span = [
              Math.max(span[0], from, launched ?? from),
              Math.min(span[1], to),
            ];
            return clipped[1] > clipped[0] ? [clipped] : [];
          }),
    ),
  );
  const totalMs = lengthOf(spent);
  const last = runs.at(-1);
  const bubbleId = launch?.bubbleId ?? onBoard?.id ?? null;
  const working = runs.some(({ status }) => isActive(status));
  return {
    bubbleId,
    threadId,
    title: short(onBoard?.goal ?? title),
    state: onBoard?.state ?? "gone",
    outcome: working
      ? null
      : ((bubbleId === null ? undefined : ended.get(bubbleId)) ?? last?.status ?? null),
    ...defined({
      provider: last?.provider,
      model: last?.model ?? undefined,
    }),
    createdAt: iso(launch?.at ?? firstTurn),
    updatedAt: iso(Math.max(...turns.map(([, to]) => to))),
    totalMs,
    ...defined({
      speechToDecisionMs: cost?.sinceSpeechMs,
      decisionMs: cost?.ms,
      decisionSource: cost?.source,
      timing: cost?.timing,
      launchMs: launch?.launchMs,
      turn0CaptureMs: launch?.captureMs,
      standbyHit: launch?.standbyHit,
      turn0FrameAttached: launch && launch.display !== undefined,
      turn0Display: launch?.display,
      firstStepMs: firstCall && Math.max(0, firstCall - start),
      firstToolMs: firstCall && Math.max(0, firstCall - firstTurn),
      ttsFirstSoundMs: launch?.ttsFirstSoundMs,
    }),
    toolTotalMs,
    modelMs: totalMs - toolTotalMs - (launched === undefined ? 0 : launched - start),
    toolCallCount: calls.length,
    toolCalls: calls.slice(-TOOL_CALLS).map(({ timing }) => timing),
  };
};

/** A bubble whose thread has not taken its goal, or never will. */
const withoutTurns = (bubble: TandemBubble, now: number): TandemBubbleTiming => {
  const over = bubble.state === "landed";
  const waited = over ? 0 : Math.max(0, now - millis(bubble.startedAt));
  return {
    bubbleId: bubble.id,
    threadId: bubble.threadId,
    title: short(bubble.goal),
    state: bubble.state,
    outcome: over ? "not-started" : null,
    createdAt: bubble.startedAt,
    updatedAt: over ? bubble.startedAt : iso(now),
    totalMs: waited,
    ...(over ? {} : { launchMs: waited }),
    toolTotalMs: 0,
    modelMs: 0,
    toolCallCount: 0,
    toolCalls: [],
  };
};

const spread = (values: ReadonlyArray<unknown>) => {
  const sorted = values.filter((value) => typeof value === "number").toSorted((a, b) => a - b);
  const at = (share: number) => sorted[Math.ceil(share * sorted.length) - 1] ?? null;
  return { count: sorted.length, p50: at(0.5), p95: at(0.95) };
};

const summaryOf = (
  events: ReadonlyArray<Event>,
  bubbles: ReadonlyArray<TandemBubbleTiming>,
): TandemSelfObservation["timingSummary"] => {
  const of = (event: string, ...fields: ReadonlyArray<readonly [string, string]>) =>
    events.filter(
      (one) => one["event"] === event && fields.every(([field, value]) => one[field] === value),
    );
  const decisions = of("tandem.decision");
  return {
    decisionMs: spread(decisions.map((one) => one["ms"])),
    sinceSpeechMs: spread(decisions.map((one) => one["sinceSpeechMs"])),
    launchMs: spread(bubbles.map((one) => one.launchMs)),
    firstStepMs: spread(bubbles.map((one) => one.firstStepMs)),
    bubbleDurationMs: spread(of("tandem.bubble.ended").map((one) => one["durationMs"])),
    ttsFirstSoundMs: spread(of("tandem.reply").map((one) => one["firstSoundMs"])),
    clusterDeMs: spread(decisions.map((one) => one["clusterDeMs"])),
    clusterWriterMs: spread(decisions.map((one) => one["clusterWriterMs"])),
    callDrops: of("tandem.call.ended", ["reason", "dropped"]).length,
    bargeInCuts: of("tandem.playback", ["outcome", "cut"], ["reason", "barge-in"]).length,
    noiseResumed: of("tandem.playback", ["reason", "noise-resumed"]).length,
    ttsFailures: of("tandem.reply", ["outcome", "failed"]).length,
    standbyHits: bubbles.filter((one) => one.standbyHit === true).length,
    turn0Attached: bubbles.filter((one) => one.turn0FrameAttached === true).length,
  };
};

const micOf = (said: Readonly<Record<string, unknown>>) => {
  const { rebuilt: _, ...mic } = said;
  return Object.keys(mic).length === 0 ? null : mic;
};

const NO_BOARD: TandemBoard = {
  revision: 0,
  path: "thread",
  listening: "off",
  bubbles: [],
  queue: [],
  driving: null,
};

export const observe = Effect.fn("TandemSelfObservation.observe")(function* (
  input: { readonly limit?: number | undefined; readonly windowMinutes?: number | undefined },
  voiceEngine: Effect.Effect<string | null>,
) {
  const session = Option.getOrUndefined(yield* Effect.serviceOption(TandemSession));
  const telemetry = Option.getOrUndefined(yield* Effect.serviceOption(TandemTelemetry));
  const now = yield* Clock.currentTimeMillis;
  const limit = input.limit ?? DEFAULT_LIMIT;
  const since = now - (input.windowMinutes ?? DEFAULT_MINUTES) * 60_000;

  const board = (yield* session?.board ?? Effect.undefined) ?? NO_BOARD;
  const vitals = yield* session?.vitals ?? Effect.undefined;
  const launches = vitals?.launches ?? [];
  const events = ((yield* telemetry?.timeline ?? Effect.undefined) ?? "")
    .split("\n")
    .flatMap((line) => Option.toArray(decodeEvent(line)))
    .filter(({ at }) => typeof at === "string" && millis(at) >= since)
    .map(({ session: _, ...event }): Event => event);
  const ended = new Map(
    events.flatMap(({ event, bubble, outcome }) =>
      event === "tandem.bubble.ended" && typeof bubble === "string" && typeof outcome === "string"
        ? [[bubble, outcome] as const]
        : [],
    ),
  );
  const worked = yield* BubbleActivity.readBubbleActivity({
    since: iso(since),
    limit,
    known: launches.map(({ threadId }) => threadId),
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Tandem could not read its bubbles' turns", { cause }).pipe(
        Effect.as<ReadonlyArray<BubbleActivity.BubbleActivity>>([]),
      ),
    ),
  );
  const own = board.bubbles.filter(isOwned);
  const recentBubbles = [
    ...worked.map((one) =>
      timingOf(
        one,
        now,
        launches.findLast(({ threadId }) => threadId === one.threadId),
        board.bubbles.find(({ threadId }) => threadId === one.threadId),
        ended,
      ),
    ),
    ...own
      .filter(
        ({ threadId, startedAt }) =>
          millis(startedAt) >= since && !worked.some((one) => one.threadId === threadId),
      )
      .map((bubble) => withoutTurns(bubble, now)),
  ]
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
  const answer: TandemSelfObservation = {
    liveState: {
      sessionActive: board.listening !== "off",
      path: board.path,
      listening: board.listening,
      voiceEngine: yield* voiceEngine,
      mic: micOf((yield* telemetry?.microphone ?? Effect.undefined) ?? {}),
      activeCallId: vitals?.callId ?? null,
      standbyReady: vitals?.standbyReady ?? false,
      board: own.map((bubble) => ({
        bubbleId: bubble.id,
        threadId: bubble.threadId,
        goal: short(bubble.goal),
        state: bubble.state,
        status: short(bubble.status),
        hasPendingApproval: asksUser(bubble),
      })),
      visibleCards: vitals?.cards ?? [],
    },
    recentBubbles,
    timingSummary: summaryOf(events, recentBubbles),
    recentTimeline: events.slice(-TIMELINE_EVENTS),
  };
  return answer;
});
