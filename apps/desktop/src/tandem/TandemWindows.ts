import { besideCursor, insideRect, type Rect } from "@t3tools/client-runtime/tandem-card-placement";
import {
  droppedTandemPill,
  TANDEM_PILL_SIZE,
  tandemPillFace,
  tandemPillFrame,
  tandemPillNeedsAttention,
  type TandemPillPlace,
  type TandemPillState,
} from "@t3tools/client-runtime/tandem-pill";
import { TandemMicrophone } from "@t3tools/client-runtime/tandem-microphone";
import type { TandemCard } from "@t3tools/contracts/tandemSession";
import type {
  TandemSurfaceEvent,
  TandemSurfaceOp,
  TandemSurfaceReply,
} from "@t3tools/contracts/tandemSurface";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { openTandemCallSocket } from "./TandemCallSocket.ts";
import { TandemCardsWindow } from "./TandemCardsWindow.ts";
import { TandemInkWindow } from "./TandemInkWindow.ts";
import { TandemKeyboard } from "./TandemKeyboard.ts";
import type { TandemVoiceFailure } from "./TandemVoiceMessages.ts";
import { TandemVoiceWindow } from "./TandemVoiceWindow.ts";
import type { TandemWindowMessage } from "./TandemWindowMessages.ts";
import { type CreateTandemWindow, TandemWindow } from "./TandemWindow.ts";

const COMPOSER = { width: 429, height: 44, padding: 18 } as const;
const READER = { width: 400, minHeight: 80, maxHeight: 320, chrome: 38 + 4, margin: 20 } as const;
const RICH_READER = { ...READER, width: 460, maxHeight: 440 } as const;
const READER_CARD = "reader";
const DOUBLE_CLICK_MS = 500;

type SetTrayAction = (show: (() => void) | undefined) => void;

const OFF: TandemPillState = {
  listening: false,
  sleeping: false,
  connecting: false,
  hearing: false,
  onCall: false,
  working: false,
  asking: false,
  status: "",
};

type Answer = Omit<TandemSurfaceReply, "id">;
const DONE: Answer = { ok: true };

const VOICE_FAILURES = {
  blocked: msg(
    "Windows is blocking the microphone. Let desktop apps use it in Settings > Privacy & security > Microphone.",
  ),
  missing: msg("Tandem found no microphone. Connect one, or type to it instead."),
  failed: msg("The microphone could not start. Try again, or type to Tandem instead."),
} satisfies Record<TandemVoiceFailure, unknown>;

const UNHEARD = {
  needsModel: msg(
    "Tandem can't hear you right now, so its microphone is off. Type to it instead, or download its speech model in Settings > Tandem so it can hear you on this PC.",
  ),
  now: msg("Tandem couldn't hear you, so its microphone is off. Try again, or type to it instead."),
};

const now = () => performance.now();

/**
 * Tandem's pill, composer, cards, reader and voice, for a server whose desktop helper has none. A window
 * that was closed or crashed is made again when there is something to show in it.
 */
export class TandemWindows {
  /** The live session is on. */
  private on = false;
  private pill: TandemWindow | undefined;
  private composer: TandemWindow | undefined;
  private cards: TandemCardsWindow | undefined;
  private reader:
    | {
        readonly page: TandemWindow;
        cardId: string;
        text: string;
        placed: boolean;
        rich: boolean;
        htmlWidth: number | undefined;
      }
    | undefined;
  private hiddenByUser = false;
  private state = OFF;
  private place: TandemPillPlace | null = null;
  /** The display the pill is on. */
  private displayId: number | undefined;
  private drag: { readonly from: Electron.Point; readonly frame: Rect } | undefined;
  private openedAt = -Infinity;
  private composing = false;
  /** The server was told the composer opened, and not yet that it closed. */
  private opened = false;
  private generation = 0;
  private keyboard: TandemKeyboard | undefined;
  private pointerIsAgents = false;
  private keysAreAgents = false;
  /** What gets the keyboard back when the agent is done with it. */
  private typing: TandemWindow | undefined;
  readonly ink: TandemInkWindow;
  private readonly voice: TandemVoiceWindow;
  private readonly microphone: TandemMicrophone;
  private readonly setTrayAction: SetTrayAction | undefined;
  private readonly onDisplays = () => {
    this.movePill();
    this.cards?.settle();
  };

  private readonly platform: NodeJS.Platform;
  private readonly create: CreateTandemWindow;
  private readonly preload: string;
  private readonly emit: (event: TandemSurfaceEvent) => void;

  constructor(
    platform: NodeJS.Platform,
    create: CreateTandemWindow,
    preloads: { readonly view: string; readonly voice: string },
    emit: (event: TandemSurfaceEvent) => void,
    setTrayAction?: SetTrayAction,
  ) {
    this.setTrayAction = setTrayAction;
    this.platform = platform;
    this.create = create;
    this.preload = preloads.view;
    this.emit = emit;
    this.ink = new TandemInkWindow(create, preloads.view, (visible) =>
      emit({ event: "ink-visibility", visible }),
    );
    this.voice = new TandemVoiceWindow(
      create,
      preloads.voice,
      (turn, pcm) => this.microphone.hears(turn, pcm),
      (turn, why) => this.microphone.captureFailed(turn, m(VOICE_FAILURES[why])),
      (turn, cut) =>
        emit({
          event: "reply-over",
          ...(turn === undefined ? {} : { turn }),
          ...(cut === undefined ? {} : { cut }),
        }),
      emit,
    );
    this.microphone = new TandemMicrophone({
      capture: (turn) => this.voice.capture(turn),
      openSocket: openTandemCallSocket,
      emit,
      chime: (which) => this.voice.chime(which),
      speech: (at, continuing) => this.voice.speech(at, continuing),
      hush: () => this.voice.hush("user"),
      problem: (what) =>
        this.cards?.show({
          id: "problem",
          kind: "notice",
          text:
            "failed" in what ? what.failed : m(what.needsModel ? UNHEARD.needsModel : UNHEARD.now),
          anchor: { kind: "cursor" },
        }),
      changed: (face) => {
        if (this.state.listening && !face.listening) this.voice.hush("stop");
        if (this.on) this.update(face);
      },
    });
  }

  /** Always answers, as the server waits for it. */
  handle(op: TandemSurfaceOp): Answer {
    try {
      return this.run(op);
    } catch (cause) {
      return {
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }
  }

  private run(op: TandemSurfaceOp): Answer {
    if (op.op === "voice") {
      if (op.session) this.begin();
      else this.end();
      return DONE;
    }
    // The reader is the user's to close, so it can outlive the session.
    if (op.op === "reader") {
      this.read(op);
      return DONE;
    }
    switch (op.op) {
      case "ink":
      case "ink-clear":
        this.ink.change(op);
        return DONE;
      case "ink-info":
        return { ok: true, ink: this.ink.marks };
      case "cursor":
        this.ink.configure(op.style, op.color);
        return DONE;
      case "helper-gone":
        this.ink.destroy();
        this.cards?.clearAll();
        if (this.on) this.microphone.helperGone();
        return DONE;
      case "pointer-passthrough":
        this.pointerIsAgents = op.on;
        this.cards?.passThrough(op.on);
        for (const page of [this.pill, this.composer, this.reader?.page]) {
          page?.window.setIgnoreMouseEvents(op.on);
        }
        this.ink.pointer(op.on);
        return DONE;
    }
    if (!this.on || this.cards === undefined) {
      return { ok: false, error: m(msg("Tandem's live session is off.")) };
    }
    switch (op.op) {
      case "session-pill":
        this.update({ asking: op.asking });
        return DONE;
      case "status":
        this.update({ working: op.working, status: op.text });
        if (!op.working && !this.composing) this.closed();
        return DONE;
      case "card":
        this.cards.show(op.card);
        return DONE;
      case "card-clear":
        this.cards.clear(op.cardId);
        return DONE;
      case "listening":
        this.microphone.listen(op.on, op.sleeping);
        if (op.on && this.microphone.isLocked) return DONE;
        return { ok: true, listening: this.microphone.isOn };
      case "control-key":
        this.microphone.controlKey(op.action);
        return DONE;
      case "call":
        this.microphone.line(op.line);
        return DONE;
      case "local-hearing":
        this.microphone.localHearing(op.ready);
        return DONE;
      case "local-words":
        this.microphone.localWords(op.stream, op.text, op.done, op.audioMs);
        return DONE;
      case "play":
        // A first chunk can still be in flight when the user mutes. Previews while off have no turn.
        if (op.turn === undefined || this.microphone.isOn) {
          this.voice.play(op.pcm, op.rate, op.first, op.turn);
        }
        return DONE;
      case "reply-signal":
        this.voice.signal(op);
        return DONE;
      case "reply-end":
        this.voice.endReply(op.turn, op.cut);
        return DONE;
      case "launcher":
        this.compose();
        return DONE;
      case "keyboard-passthrough":
        this.lendKeyboard(op.on);
        return DONE;
    }
  }

  screen(isLocked: boolean) {
    this.microphone.screen(isLocked);
  }

  /** The server is gone, and everything it put on screen with it. */
  reset() {
    this.end();
    this.closeReader();
  }

  private begin() {
    if (this.on) return;
    this.state = OFF;
    if (this.platform === "win32") this.keyboard ??= new TandemKeyboard();
    this.displayId = undefined;
    this.showPill();
    this.composer ??= this.openComposer();
    this.cards ??= new TandemCardsWindow(
      this.platform,
      this.create,
      this.preload,
      () => this.ownFrames(),
      (card) => this.shown(card),
    );
    this.voice.open();
    this.on = true;
    Electron.screen.on("display-added", this.onDisplays);
    Electron.screen.on("display-removed", this.onDisplays);
    Electron.screen.on("display-metrics-changed", this.onDisplays);
    this.emit({ event: "listening", state: "off" });
  }

  private end() {
    this.ink.destroy();
    if (!this.on && this.pill === undefined) return;
    this.on = false;
    this.setHidden(false);
    this.microphone.end();
    this.voice.destroy();
    Electron.screen.removeListener("display-added", this.onDisplays);
    Electron.screen.removeListener("display-removed", this.onDisplays);
    Electron.screen.removeListener("display-metrics-changed", this.onDisplays);
    if (this.composer?.hasKeyboard) this.keyboard?.giveBack();
    this.pill?.destroy();
    this.composer?.destroy();
    this.cards?.destroy();
    this.pill = this.composer = this.cards = undefined;
    this.composing = false;
    this.pointerIsAgents = false;
    this.keysAreAgents = false;
    this.typing = undefined;
    this.drag = undefined;
    this.closed();
  }

  private open(
    view: "pill" | "composer" | "reader",
    takesKeyboard: boolean,
    onMessage: (message: TandemWindowMessage) => void,
    onGone: () => void,
  ) {
    const page = new TandemWindow(
      this.create,
      this.preload,
      view,
      takesKeyboard,
      onMessage,
      onGone,
    );
    if (view === "pill") {
      page.window.webContents.on("context-menu", () => this.pillMenu(page));
    }
    if (takesKeyboard) this.keyboard?.watch(page.window);
    if (this.pointerIsAgents) page.window.setIgnoreMouseEvents(true);
    return page;
  }

  private ownFrames(): ReadonlyArray<Rect> {
    return [this.pill, this.composer, this.reader?.page].flatMap((page) =>
      page?.window.isVisible() === true ? [page.window.getBounds()] : [],
    );
  }

  private shown({ id, approval }: TandemCard) {
    this.emit({
      event: "card-shown",
      cardId: id,
      ...(approval === undefined ? {} : { approvalVersion: approval.version }),
      at: now(),
    });
  }

  /** The agent's keys go to whatever is in front, so that can't be where the user types to Tandem. */
  private lendKeyboard(on: boolean) {
    this.keysAreAgents = on;
    if (on) {
      this.typing = [this.composer, this.reader?.page].find((page) => page?.hasKeyboard);
      if (this.typing !== undefined) this.keyboard?.giveBack();
      return;
    }
    const page = this.typing;
    this.typing = undefined;
    // As on the Mac, a click elsewhere takes the keyboard for good.
    if (page === undefined || this.pointerIsAgents || this.keyboard?.isBack !== true) return;
    if (!page.window.isDestroyed() && page.window.isVisible()) this.keyboard.take(page.window);
  }

  // The pill.

  private pillMenu(page: TandemWindow) {
    Electron.Menu.buildFromTemplate([
      {
        label: m(msg("Hide Tandem")),
        click: () => {
          if (this.pill !== page || this.composing) return;
          if (!this.microphone.isOn) this.voice.hush("stop");
          this.microphone.mute();
          this.setHidden(true);
          page.hide();
        },
      },
      {
        label: m(msg("Clear On-Screen Overlays")),
        click: () => {
          if (this.pill !== page) return;
          this.cards?.clear("problem");
          this.closeReader();
          this.emit({ event: "clear-overlays" });
        },
      },
    ]).popup({ window: page.window });
  }

  private setHidden(hidden: boolean) {
    if (this.hiddenByUser === hidden) return;
    this.hiddenByUser = hidden;
    this.setTrayAction?.(hidden ? this.restorePill : undefined);
  }

  private readonly restorePill = () => {
    if (!this.hiddenByUser) return;
    this.setHidden(false);
    this.showPill();
  };

  private update(change: Partial<TandemPillState>) {
    const before = this.state;
    this.state = { ...before, ...change };
    if (this.hiddenByUser) {
      if (!tandemPillNeedsAttention(before, this.state)) return;
      this.setHidden(false);
    }
    if (this.composing) this.drawPill();
    else this.showPill();
  }

  private showPill() {
    this.pill ??= this.open(
      "pill",
      false,
      (message) => this.onPill(message),
      () => {
        this.pill = undefined;
        this.drag = undefined;
      },
    );
    if (!this.pill.window.isVisible()) this.movePill();
    this.drawPill();
    this.pill.show();
  }

  private drawPill() {
    const face = tandemPillFace(this.state);
    this.pill?.send({
      ...face,
      view: "pill",
      words: m(face.words),
      stopLabel: m(msg("Stop")),
      micLabel: m(msg("Microphone")),
    });
  }

  /** The display the pill is on, or the user's while it has none. */
  private room(): Rect {
    const display =
      Electron.screen.getAllDisplays().find(({ id }) => id === this.displayId) ??
      Electron.screen.getDisplayNearestPoint(Electron.screen.getCursorScreenPoint());
    this.displayId = display.id;
    return display.workArea;
  }

  private movePill() {
    const room = this.room();
    const frame = tandemPillFrame(this.place, room);
    this.pill?.move(frame);
    this.shapePill();
    this.moveComposer(this.composer?.window.getBounds().height ?? COMPOSER.height);
  }

  /**
   * Windows makes no window lower than a title bar, which at 100% is a little more than the pill. The
   * shape is in the pixels of the display the pill is on, so another scale needs it again.
   */
  private shapePill() {
    if (this.platform !== "win32") return;
    this.pill?.window.setShape([{ x: 0, y: 0, ...TANDEM_PILL_SIZE }]);
  }

  /** In the pill's place, wider. */
  private moveComposer(height: number) {
    const room = this.room();
    const pill = tandemPillFrame(this.place, room);
    const x = pill.x + pill.width / 2 - COMPOSER.width / 2;
    this.composer?.move(insideRect({ x, y: pill.y, width: COMPOSER.width, height }, room, 4));
  }

  private onPill(message: TandemWindowMessage) {
    switch (message.type) {
      case "open":
        return this.compose();
      case "mic":
        return this.microphone.toggle();
      case "stop":
        this.voice.hush("stop");
        return this.emit({ event: "stop" });
      case "drag":
        return this.dragPill(message.phase);
    }
  }

  private dragPill(phase: "press" | "move" | "end") {
    if (this.pill === undefined) return;
    const cursor = Electron.screen.getCursorScreenPoint();
    if (phase === "press") {
      this.drag = { from: cursor, frame: this.pill.window.getBounds() };
      return;
    }
    if (this.drag === undefined) return;
    const { from, frame } = this.drag;
    const moved = { ...frame, x: frame.x + cursor.x - from.x, y: frame.y + cursor.y - from.y };
    if (phase === "move") {
      const scale = () =>
        Electron.screen.getDisplayMatching(this.pill!.window.getBounds()).scaleFactor;
      const was = scale();
      this.pill.move({ ...moved, ...TANDEM_PILL_SIZE });
      if (scale() !== was) this.shapePill();
      return;
    }
    this.drag = undefined;
    const display = Electron.screen.getDisplayMatching(moved);
    this.displayId = display.id;
    this.place = droppedTandemPill(moved, display.workArea);
    this.movePill();
  }

  // Typing.

  private openComposer() {
    return this.open(
      "composer",
      true,
      (message) => this.onComposer(message),
      () => {
        // Closing it is cancelling.
        if (this.composing) this.stopComposing();
        this.composer = undefined;
        this.closed();
      },
    );
  }

  private compose() {
    if (!this.on) return;
    this.setHidden(false);
    this.composer ??= this.openComposer();
    const page = this.composer;
    this.keyboard?.remember();
    if (!this.composing) {
      this.composing = true;
      this.openedAt = now();
      this.moveComposer(COMPOSER.height);
      page.send({
        view: "composer",
        placeholder: this.state.working
          ? m(msg("Type to steer…"))
          : m(msg("Tell Tandem what to do…")),
        sendLabel: m(msg("Send")),
      });
      this.opened = true;
      this.emit({ event: "opened" });
    }
    if (this.keysAreAgents) {
      page.show();
      this.typing = page;
    } else {
      page.window.show();
      page.window.focus();
      // Windows keeps a program that wasn't clicked, as when The Hub's own page asks, out of front.
      if (!page.window.isFocused()) this.keyboard?.take(page.window);
    }
    this.pill?.hide();
  }

  private stopComposing() {
    this.composing = false;
    const hadKeyboard = this.composer?.hasKeyboard === true;
    this.showPill();
    if (this.composer?.window.isDestroyed() === false) this.composer.hide();
    if (hadKeyboard) this.keyboard?.giveBack();
  }

  private closed() {
    if (!this.opened) return;
    this.opened = false;
    this.emit({ event: "closed" });
  }

  private onComposer(message: TandemWindowMessage) {
    if (!this.composing) return;
    switch (message.type) {
      case "height":
        return this.moveComposer(Math.max(COMPOSER.height, message.height + COMPOSER.padding));
      case "submit":
        // It stays open for the server until the work is over, so a follow-up joins it.
        this.stopComposing();
        this.voice.hush("user");
        return this.emit({
          event: "prompt",
          text: message.text,
          generation: ++this.generation,
        });
      case "left":
        // Not when the agent borrowed it.
        if (this.keysAreAgents || this.composer?.hasKeyboard) return;
        this.stopComposing();
        return this.closed();
      case "close":
        this.stopComposing();
        return this.closed();
      case "reset":
        if (now() - this.openedAt > DOUBLE_CLICK_MS) return;
        this.place = null;
        return this.movePill();
    }
  }

  // The reader.

  private read({
    title,
    text,
    cardId = READER_CARD,
    html,
    width,
    height,
    blocks,
    leadIn,
  }: Extract<TandemSurfaceOp, { op: "reader" }>) {
    if (text === "") return this.closeReader();
    const rich = Boolean(blocks?.length);
    const htmlWidth = html ? Math.min(640, Math.max(360, width ?? 520)) : undefined;
    this.reader ??= {
      htmlWidth,
      page: this.open(
        "reader",
        true,
        (message) => this.onReader(message),
        () => this.dismissReader(),
      ),
      cardId,
      text,
      placed: false,
      rich,
    };
    // The preload measures line wrapping before the first height message sizes the window.
    if (
      html ||
      !this.reader.placed ||
      this.reader.rich !== rich ||
      this.reader.htmlWidth !== htmlWidth
    ) {
      const window = this.reader.page.window;
      window.setContentSize(
        htmlWidth ?? (rich ? RICH_READER.width : READER.width),
        html
          ? Math.max(120, Math.min(560, height ?? 320))
          : this.reader.placed
            ? window.getBounds().height
            : READER.minHeight,
      );
      this.reader.rich = rich;
    }
    this.reader.htmlWidth = htmlWidth;
    this.reader.cardId = cardId;
    this.reader.text = text;
    this.reader.page.send({
      view: "reader",
      cardId,
      ...(html && { html }),
      title,
      text,
      ...(blocks && { blocks, leadIn: leadIn ?? "" }),
      peakLabel: m(msg("Peak")),
      latestLabel: m(msg("Latest")),
      sayLabel: m(msg("Say:")),
      yesNoLabel: m(msg("Yes / No")),
      copyLabel: m(msg("Copy")),
      closeLabel: m(msg("Close")),
    });
  }

  private dismissReader() {
    const reader = this.reader;
    if (!reader) return;
    this.closeReader();
    this.emit({ event: "reader-dismissed", cardId: reader.cardId });
  }

  private closeReader() {
    const page = this.reader?.page;
    this.reader = undefined;
    if (page?.hasKeyboard) this.keyboard?.giveBack();
    page?.destroy();
  }

  private onReader(message: TandemWindowMessage) {
    const reader = this.reader;
    if (reader === undefined) return;
    if (message.type === "close") return this.dismissReader();
    if (message.type === "copy") return Electron.clipboard.writeText(reader.text);
    if (message.type === "reader-action") {
      if (reader.htmlWidth && message.cardId === reader.cardId)
        this.emit({ event: "reader-action", cardId: reader.cardId, action: message.action });
      return;
    }
    if (message.type === "reader-link") {
      const url = URL.parse(message.url);
      if (url?.hostname && (url.protocol === "https:" || url.protocol === "http:")) {
        void Electron.shell.openExternal(url.href).catch(() => {});
      }
      return;
    }
    if (message.type !== "height") return;
    const cursor = Electron.screen.getCursorScreenPoint();
    const bounds = reader.page.window.getBounds();
    const room = reader.placed
      ? Electron.screen.getDisplayMatching(bounds).workArea
      : Electron.screen.getDisplayNearestPoint(cursor).workArea;
    const layout = reader.htmlWidth
      ? { width: reader.htmlWidth, minHeight: 120, maxHeight: 560, chrome: 38 + 26 }
      : reader.rich
        ? RICH_READER
        : READER;
    const size = {
      width: layout.width,
      height: Math.min(
        layout.maxHeight,
        room.height - READER.margin * 2,
        Math.max(layout.minHeight, message.height + layout.chrome),
      ),
    };
    // New words stay where the user has the reader.
    reader.page.move(
      reader.placed
        ? insideRect({ x: bounds.x, y: bounds.y, ...size }, room, READER.margin)
        : besideCursor(size, cursor, room, this.ownFrames()),
    );
    reader.placed = true;
    reader.page.show();
    this.emit({ event: "card-shown", cardId: READER_CARD, at: now() });
  }
}
