import type { TandemHealthReport } from "@t3tools/contracts/tandemSession";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { overlap, type Spans } from "./TandemSpans.ts";

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const WINDOW = 15 * 60_000;

/** Correlate in the session, before projection. Even an utterance id stays off disk. */
export const launchTracker = () => {
  const last = new Map<string, { at: number; spans: Spans | undefined }>();
  return (source: string | undefined, at: number, spans?: Spans) => {
    if (source === undefined) return false;
    let duplicate = false;
    for (const [id, previous] of last) {
      if (at - previous.at > 3000) last.delete(id);
      else if (source === id || overlap(previous.spans, spans)) duplicate = true;
    }
    last.set(source, { at, spans });
    return duplicate;
  };
};

const parse = (line: string) => {
  try {
    const row: unknown = JSON.parse(line);
    return isRecord(row) ? row : undefined;
  } catch {
    return undefined;
  }
};

const burst = (times: number[], count: number, window: number) =>
  times.some((at, i) => i >= count - 1 && at - times[i + 1 - count]! <= window);

export function analyze(
  now: number,
  traces: readonly string[],
  session: readonly string[],
): TandemHealthReport {
  const recent = (at: number) => at <= now && at >= now - WINDOW;
  const spans = traces
    .flatMap((line) => {
      const row = parse(line);
      if (
        row?.type !== "effect-span" ||
        typeof row.startTimeUnixNano !== "string" ||
        !isRecord(row.attributes) ||
        typeof row.name !== "string" ||
        !row.name.startsWith("Tandem")
      )
        return [];
      const at = Math.floor(Number(row.startTimeUnixNano) / 1e6);
      return recent(at) ? [{ at, name: row.name, fields: row.attributes }] : [];
    })
    .sort((a, b) => a.at - b.at);
  const ended: number[] = [],
    rebuilt: number[] = [],
    repeated: number[] = [],
    dropped: number[] = [];
  let crash = false,
    duplicate = false,
    sustained = false,
    stuck = false;
  let lost = 0,
    ignored = 0,
    lastSample = 0,
    lastDecision = 0;
  for (const { at, name, fields } of spans) {
    switch (name) {
      case "Tandem.helperEnded":
        if (fields.how === "exited") crash = true;
        if (fields.how === "exited" || fields.how === "lost") ended.push(at);
        break;
      case "Tandem.microphone":
        if (fields.rebuilt === true) rebuilt.push(at);
        if (typeof fields.droppedBuffers === "number") {
          lost = fields.droppedBuffers > 0 ? (at - lastSample <= 7500 ? lost + 1 : 1) : 0;
          lastSample = at;
          sustained ||= lost >= 3;
        }
        break;
      case "TandemSession.decide":
        duplicate ||= fields.duplicateLaunch === true;
        if (fields.repeatedReply === true) repeated.push(at);
        ignored = fields.ignoreOnly === true ? (at - lastDecision <= 30000 ? ignored + 1 : 1) : 0;
        lastDecision = at;
        stuck ||= ignored >= 6;
        break;
      case "TandemCall.leave":
        if (fields.dropped === true) dropped.push(at);
        break;
    }
  }
  const anomalies: Array<TandemHealthReport["anomalies"][number]> = [];
  if (crash) anomalies.push("helper-crash");
  if (burst(ended, 3, 60000)) anomalies.push("helper-loop");
  if (burst(rebuilt, 3, 30000)) anomalies.push("microphone-rebuild");
  if (sustained) anomalies.push("dropped-buffers");
  if (duplicate) anomalies.push("duplicate-launch");
  if (burst(repeated, 3, 30000)) anomalies.push("repeat-reply");
  if (stuck) anomalies.push("ignore-only");
  if (burst(dropped, 3, 120000)) anomalies.push("call-drop");
  const bubbleExits = session.filter((line) => {
    const row = parse(line);
    if (typeof row?.at !== "string" || !isRecord(row.outcome)) return false;
    const at = DateTime.make(row.at);
    const { kind } = row.outcome;
    return (
      Option.isSome(at) &&
      recent(DateTime.toEpochMillis(at.value)) &&
      (kind === "popped" || kind === "merged" || kind === "promoted")
    );
  }).length;
  return { anomalies, bubbleExits };
}

interface Attempts {
  readonly lastAttempt: number | null;
  readonly failures: number;
}
const MAX_FAILURES = 2;
export const breaker = ({ lastAttempt, failures }: Attempts, now: number) =>
  failures >= MAX_FAILURES
    ? "halted"
    : lastAttempt !== null && now - lastAttempt < 3_600_000
      ? "cooldown"
      : "ready";

export const finish = (state: Attempts, result: "failed" | "rolled_back" | "reviewed") => ({
  lastAttempt: state.lastAttempt,
  failures: state.failures + (result === "reviewed" ? 0 : 1),
});
