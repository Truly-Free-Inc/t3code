/**
 * Steps that a bubble tried without an approval, until each is approved or asked about
 * (docs/internals/26_tandem-turns-redesign.md, "A refused call asks").
 */
import type { TandemAction, TandemBubble } from "@t3tools/contracts/tandemSession";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import type { Step } from "./TandemApprovalRecords.ts";
import type { StepCall } from "./TandemApprovals.ts";
import * as TandemBoardLogic from "./TandemBoard.ts";
import type { Answer } from "./TandemDecisionSource.ts";
import type { CallWords } from "./TandemReading.ts";

interface Refusal {
  readonly bubbleId: string;
  readonly step: Step;
  /** How the model reads of it. */
  readonly line: string;
  /** The call that was told of it, and the version of its words by then. */
  readonly call: Pick<CallWords, "callId" | "rev"> | undefined;
  /** The fallback was asked with it. */
  readonly read: boolean;
}

/** The board repeats a question in every ask, so a long text is cut there. */
const LONGEST = 1500;

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/**
 * What the user reads about a call. Only from fields that hold plain text, as others can hold a
 * secret; most tools name whom it is for by an id, and then the bubble's goal says it.
 */
export const stepOf = ({ goal }: Pick<TandemBubble, "goal">, call: StepCall): Step => {
  const input = isRecord(call.input) ? call.input : {};
  const textOf = (...names: ReadonlyArray<string>) =>
    names.flatMap((name) => {
      const value = input[name];
      return typeof value === "string" && value.trim() !== "" ? [value.trim()] : [];
    });
  const [text = goal] =
    call.action === "send"
      ? [textOf("title", "text", "message", "body").join("\n\n") || goal]
      : textOf("name");
  const what = text.slice(0, LONGEST);
  const [to = call.action === "delete" ? what : goal] = textOf("to");
  return { action: call.action, what, to };
};

const kindOf = (bubbleId: string, action: Step["action"]) => `${bubbleId}/${action}`;

export const make = Effect.gen(function* () {
  const open = yield* Ref.make<ReadonlyArray<Refusal>>([]);
  /** The kinds of step that the user said no to, until their bubble gets more work. */
  const noTo = yield* Ref.make<ReadonlySet<string>>(new Set());

  return {
    /** The model hears of it next. A new try for the same recipient replaces the last. */
    tried: (bubbleId: string, step: Step, line: string, call: Refusal["call"]) =>
      Ref.update(open, (all) => [
        ...all.filter(
          (one) =>
            one.bubbleId !== bubbleId || one.step.action !== step.action || one.step.to !== step.to,
        ),
        { bubbleId, step, line, call, read: false },
      ]),
    /** The fallback is asked with these lines. */
    read: (lines: ReadonlyArray<string>) =>
      Ref.update(open, (all) =>
        all.map((one) => (lines.includes(one.line) ? { ...one, read: true } : one)),
      ),
    declined: (now: TandemBoardLogic.SessionState, approvalId: string) =>
      Ref.update(noTo, (all) => {
        const asked = now.board.bubbles.find(({ approval }) => approval?.id === approvalId);
        return asked?.approval === undefined || asked.approval.approved !== undefined
          ? all
          : new Set(all).add(kindOf(asked.id, asked.approval.action));
      }),
    stopped: Ref.set(open, []),
    /** The model answered: what it neither approved nor asked about becomes a question here. */
    answered: Effect.fn("TandemRefusals.answered")(function* (
      now: TandemBoardLogic.SessionState,
      actions: ReadonlyArray<TandemAction>,
      from?: Answer["from"],
    ) {
      const worked = actions.flatMap((action) =>
        action.kind === "add" || action.kind === "steer"
          ? [action.bubbleId]
          : action.kind === "merge"
            ? [action.into]
            : [],
      );
      const no = yield* Ref.updateAndGet(
        noTo,
        (all) =>
          new Set([...all].filter((kind) => !worked.some((id) => kind.startsWith(`${id}/`)))),
      );
      const ask: Array<Refusal> = [];
      const left: Array<Refusal> = [];
      for (const one of yield* Ref.get(open)) {
        const { bubbleId, step, call } = one;
        const answered =
          from === undefined
            ? one.read
            : call?.callId === from.callId && from.heard.rev >= call.rev;
        if (!answered || TandemBoardLogic.mayDo(now, bubbleId, step.action) === "hearing") {
          left.push(one);
          continue;
        }
        const bubble = now.board.bubbles.find(({ id }) => id === bubbleId);
        // The run that tried it is over, so the next one tries what the user wants now.
        const replaced = actions.some(
          (action) => action.kind === "steer" && action.bubbleId === bubbleId,
        );
        if (
          bubble !== undefined &&
          TandemBoardLogic.isOwned(bubble) &&
          bubble.status !== "Stopped" &&
          !replaced &&
          !no.has(kindOf(bubbleId, step.action)) &&
          TandemBoardLogic.isUnanswered(now, bubbleId, step.action)
        ) {
          ask.push(one);
        }
      }
      yield* Ref.set(open, left);
      return TandemBoardLogic.askTried(now, ask);
    }),
  };
});
