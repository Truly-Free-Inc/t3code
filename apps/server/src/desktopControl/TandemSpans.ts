/** Where in a call's audio words were said. That tells them apart however often they are read again. */

export interface Span {
  readonly callId: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** From the first word to the last. */
export type Spans = readonly [Span, ...ReadonlyArray<Span>];

const middle = ({ startMs, endMs }: Span) => (startMs + endMs) / 2;

/** Times move a little when audio is read again, so two words side by side can touch. */
const isSame = (one: Span, other: Span) => {
  if (one.callId !== other.callId) return false;
  const [short, long] =
    one.endMs - one.startMs <= other.endMs - other.startMs ? [one, other] : [other, one];
  return middle(short) >= long.startMs && middle(short) <= long.endMs;
};

const compare =
  (holds: (one: Spans, other: Spans) => boolean) =>
  /** Undefined without the times of both, or when they are of two calls. */
  (one: Spans | undefined, other: Spans | undefined) =>
    one === undefined || other === undefined || one[0].callId !== other[0].callId
      ? undefined
      : holds(one, other);

/** Whether they share a word, or part of one that was heard as two. */
export const overlap = compare((one, other) =>
  one.some((word) => other.some((heard) => isSame(word, heard))),
);

/** Whether the last word of `one` was over by the end of `other`. */
export const isOverBy = compare((one, other) => {
  const [last, end] = [one.at(-1) ?? one[0], other.at(-1) ?? other[0]];
  return middle(last) <= end.endMs || isSame(last, end);
});
