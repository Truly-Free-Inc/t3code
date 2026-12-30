import type { TandemReplyOver } from "@t3tools/contracts/tandemSession";

type Cut = TandemReplyOver["cut"];

/**
 * Tells the server when a reply it numbered is over, so that it can say the next one
 * (native/desktop-control/SpokenTurn.swift on the Mac).
 */
export class SpokenTurn {
  private turn: number | undefined;
  private ended = false;
  private pieces = 0;
  private readonly over: (turn: number, cut?: Cut) => void;

  constructor(over: (turn: number, cut?: Cut) => void) {
    this.over = over;
  }

  begin(turn: number | undefined) {
    this.cut("user");
    this.turn = turn;
    this.ended = false;
    this.pieces = 0;
  }

  /** One more piece of audio was queued. What it returns is for when that piece has played. */
  queued() {
    const { turn } = this;
    this.pieces += 1;
    return () => {
      if (turn === undefined || turn !== this.turn) return;
      this.pieces -= 1;
      this.check();
    };
  }

  /** Nothing more of this reply comes. */
  end(turn: number) {
    // It never began here, or was over before its end was known.
    if (turn !== this.turn) return this.over(turn);
    this.ended = true;
    this.check();
  }

  is(turn: number) {
    return turn === this.turn;
  }

  cut(by: Cut) {
    if (this.turn !== undefined) this.finish(by);
  }

  /** The speaker is gone, so nothing says when the rest has played. */
  lost() {
    this.pieces = 0;
    this.check();
  }

  private check() {
    if (this.ended && this.pieces === 0) this.finish();
  }

  private finish(cut?: Cut) {
    const { turn } = this;
    this.turn = undefined;
    if (turn !== undefined) this.over(turn, cut);
  }
}
