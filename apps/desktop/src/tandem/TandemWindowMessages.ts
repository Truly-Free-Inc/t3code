import type { TandemInkMark, TandemReaderBlock } from "@t3tools/contracts/tandemSurface";
import type { TandemCursorStyle } from "@t3tools/contracts/desktopControl";
import type { TandemCardKind } from "@t3tools/contracts/tandemSession";

export type TandemView = "pill" | "composer" | "cards" | "reader" | "ink";

export interface TandemCardFace {
  readonly id: string;
  /** Goes up with every change, so a measurement or a place for older words is dropped. */
  readonly rev: number;
  readonly kind: TandemCardKind;
  readonly lines: ReadonlyArray<{
    readonly text: string;
    readonly look: "heading" | "body" | "note";
  }>;
}

/** From the main process to a Tandem window. Words arrive translated. */
export type TandemWindowUpdate =
  | { readonly view: "ink"; readonly marks: readonly TandemInkMark[]; readonly closeLabel: string }
  | {
      readonly view: "agent";
      readonly following: boolean;
      readonly degrees?: number;
      readonly parked?: { readonly x: number; readonly y: number } | null;
      readonly review?: {
        readonly id: number;
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly label: string;
        readonly seconds: number;
      } | null;
      readonly style: TandemCursorStyle;
      readonly color: string;
      readonly at: { readonly x: number; readonly y: number } | null;
    }
  | {
      readonly view: "pill";
      readonly mark: "logo" | "faded-logo" | "moon" | "stop";
      readonly mic: "open" | "waiting" | "crossed";
      readonly words: string;
      readonly dimmed: boolean;
      readonly hearing: boolean;
      readonly onCall: boolean;
      readonly stopLabel: string;
      readonly micLabel: string;
    }
  | { readonly view: "composer"; readonly placeholder: string; readonly sendLabel: string }
  | { readonly view: "cards"; readonly cards: ReadonlyArray<TandemCardFace> }
  | {
      readonly view: "places";
      readonly closeLabel: string;
      readonly places: ReadonlyArray<{
        readonly id: string;
        readonly rev: number;
        readonly x: number;
        readonly y: number;
      }>;
      /** Where the close button is, while the pointer is on a card. */
      readonly close: { readonly x: number; readonly y: number } | null;
    }
  | {
      readonly view: "reader";
      readonly html?: string;
      readonly cardId: string;
      readonly title: string;
      readonly text: string;
      readonly blocks?: readonly TandemReaderBlock[];
      readonly leadIn?: string;
      readonly peakLabel: string;
      readonly latestLabel: string;
      readonly sayLabel: string;
      readonly yesNoLabel: string;
      readonly copyLabel: string;
      readonly closeLabel: string;
    };

/** From a Tandem window to the main process. */
export type TandemWindowMessage =
  | { readonly type: "review-shown"; readonly id: number }
  | { readonly type: "ink-hover"; readonly on: boolean }
  | { readonly type: "ink-close"; readonly id: number }
  /** The keyboard left the empty composer. */
  | { readonly type: "left" }
  | { readonly type: "open" | "mic" | "stop" | "reset" }
  | { readonly type: "drag"; readonly phase: "press" | "move" | "end" }
  | { readonly type: "submit"; readonly text: string }
  | { readonly type: "height"; readonly height: number }
  | {
      readonly type: "measured";
      readonly id: string;
      readonly rev: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: "shown"; readonly id: string; readonly rev: number }
  | { readonly type: "reader-action"; readonly cardId: string; readonly action: string }
  | { readonly type: "reader-link"; readonly url: string }
  | { readonly type: "close" | "copy" };
