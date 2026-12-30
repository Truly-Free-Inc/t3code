import { besideCursor, insideRect, type Rect } from "@t3tools/client-runtime/tandem-card-placement";
import {
  droppedTandemPill,
  TANDEM_PILL_SIZE,
  tandemPillFace,
  tandemPillFrame,
  type TandemPillPlace,
  type TandemPillState,
} from "@t3tools/client-runtime/tandem-pill";
import type { TandemCard } from "@t3tools/contracts/tandemSession";
import type {
  TandemSurfaceEvent,
  TandemSurfaceOp,
  TandemSurfaceReply,
} from "@t3tools/contracts/tandemSurface";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import {
  activateWindowsForeground,
  loadWindowsForegroundApi,
  type WindowsForegroundApi,
} from "../electron/WindowsForeground.ts";
import { m } from "../i18n/messages.ts";
import { TandemCardsWindow } from "./TandemCardsWindow.ts";
import type { TandemWindowMessage } from "./TandemWindowMessages.ts";
import { type CreateTandemWindow, TandemWindow } from "./TandemWindow.ts";

const COMPOSER = { width: 429, height: 44, padding: 18 } as const;
const READER = { width: 460, minHeight: 140, maxHeight: 420, chrome: 40 + 4, margin: 20 } as const;
const READER_CARD = "reader";
const DOUBLE_CLICK_MS = 500;

const OFF: TandemPillState = {
  listening: false,
  sleeping: false,
  working: false,
  asking: false,
  status: "",
};

type Answer = Omit<TandemSurfaceReply, "id">;
const DONE: Answer = { ok: true };

const now = () => performance.now();

/** Tandem's pill, composer, cards and reader, drawn for a server whose desktop helper can't. */
export class TandemWindows {
  private pill: TandemWindow | undefined;
  private composer: TandemWindow | undefined;
  private cards: TandemCardsWindow | undefined;
  private reader: { readonly page: TandemWindow; text: string; placed: boolean } | undefined;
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
  private foreground: WindowsForegroundApi | undefined;
  /** What had the keyboard before the composer took it. */
  private before: bigint | undefined;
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
    preload: string,
    emit: (event: TandemSurfaceEvent) => void,
  ) {
    this.platform = platform;
    this.create = create;
    this.preload = preload;
    this.emit = emit;
  }

  handle(op: TandemSurfaceOp): Answer {
    if (op.op === "voice") {
      if (op.session) this.begin();
      else this.end();
      return DONE;
    }
    // The reader is the user's to close, so it can outlive the session.
    if (op.op === "reader") {
      this.read(op.title, op.text);
      return DONE;
    }
    if (this.pill === undefined || this.cards === undefined) {
      return { ok: false, error: m(msg("Tandem's live session is off.")) };
    }
    switch (op.op) {
      case "session-pill":
        this.update({ sleeping: op.sleeping, asking: op.asking });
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
        this.emit({ event: "listening", state: "off" });
        return op.on
          ? { ok: false, error: m(msg("Tandem can't listen on Windows yet. Type to it instead.")) }
          : { ok: true, listening: false };
      case "launcher":
        this.compose();
        return DONE;
      case "pointer-passthrough":
        this.cards.pointerIsAgents = op.on;
        for (const page of [this.pill, this.composer, this.reader?.page]) {
          page?.window.setIgnoreMouseEvents(op.on);
        }
        return DONE;
    }
  }

  /** The server is gone, and everything it put on screen with it. */
  reset() {
    this.end();
    this.closeReader();
  }

  private begin() {
    if (this.pill !== undefined) return;
    this.state = OFF;
    this.pill = this.open("pill", false, (message) => this.onPill(message));
    // Windows makes no window lower than a title bar, which at 100% is a little more than the pill.
    if (this.platform === "win32") {
      this.pill.window.setShape([{ x: 0, y: 0, ...TANDEM_PILL_SIZE }]);
    }
    this.composer = this.open("composer", true, (message) => this.onComposer(message));
    this.cards = new TandemCardsWindow(
      this.create,
      this.preload,
      () => this.ownFrames(),
      (card) => this.shown(card),
    );
    Electron.screen.on("display-added", this.onDisplays);
    Electron.screen.on("display-removed", this.onDisplays);
    Electron.screen.on("display-metrics-changed", this.onDisplays);
    if (this.platform === "win32") {
      void loadWindowsForegroundApi().then(
        (api) => (this.foreground = api),
        () => {},
      );
    }
    this.displayId = undefined;
    this.drawPill();
    this.movePill();
    this.pill.show();
    this.emit({ event: "listening", state: "off" });
  }

  private end() {
    if (this.pill === undefined) return;
    Electron.screen.removeListener("display-added", this.onDisplays);
    Electron.screen.removeListener("display-removed", this.onDisplays);
    Electron.screen.removeListener("display-metrics-changed", this.onDisplays);
    this.pill.destroy();
    this.composer?.destroy();
    this.cards?.destroy();
    this.pill = this.composer = this.cards = undefined;
    this.composing = false;
    this.drag = undefined;
    this.closed();
  }

  private open(
    view: "pill" | "composer" | "reader",
    takesKeyboard: boolean,
    onMessage: (message: TandemWindowMessage) => void,
  ) {
    return new TandemWindow(this.create, this.preload, view, takesKeyboard, onMessage);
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

  // The pill.

  private update(change: {
    readonly [K in keyof TandemPillState]?: TandemPillState[K] | undefined;
  }) {
    const known = Object.entries(change).filter(([, value]) => value !== undefined);
    this.state = { ...this.state, ...Object.fromEntries(known) };
    this.drawPill();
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
    this.moveComposer(this.composer?.window.getBounds().height ?? COMPOSER.height);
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
        this.cards?.show({
          id: "problem",
          kind: "notice",
          text: m(msg("Tandem can't listen on Windows yet. Click the pill and type instead.")),
          anchor: { kind: "cursor" },
        });
        return;
      case "stop":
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
    if (phase === "move") return this.pill.move({ ...moved, ...TANDEM_PILL_SIZE });
    this.drag = undefined;
    const display = Electron.screen.getDisplayMatching(moved);
    this.displayId = display.id;
    this.place = droppedTandemPill(moved, display.workArea);
    this.movePill();
  }

  // Typing.

  private compose() {
    const page = this.composer;
    if (page === undefined) return;
    if (!this.composing) {
      this.composing = true;
      this.before = this.foreground?.getForegroundWindow();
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
    page.window.show();
    page.window.focus();
    this.pill?.hide();
    // Windows keeps a program that wasn't clicked, as when The Hub's own page asks, out of front.
    if (this.platform === "win32" && !page.window.isFocused()) {
      void activateWindowsForeground(page.window.getNativeWindowHandle()).catch(() => {});
    }
  }

  private stopComposing() {
    this.composing = false;
    const hadKeyboard = this.composer?.window.isFocused() === true;
    this.pill?.show();
    this.composer?.hide();
    // Windows leaves nothing in front when the window next in line is one that can't be.
    if (hadKeyboard && this.before) this.foreground?.setForegroundWindow(this.before);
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
        return this.emit({
          event: "prompt",
          text: message.text,
          generation: ++this.generation,
        });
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

  private read(title: string, text: string) {
    if (text === "") return this.closeReader();
    this.reader ??= {
      page: this.open("reader", true, (message) => this.onReader(message)),
      text,
      placed: false,
    };
    this.reader.text = text;
    this.reader.page.send({
      view: "reader",
      title,
      text,
      copyLabel: m(msg("Copy")),
      closeLabel: m(msg("Close")),
    });
  }

  private closeReader() {
    this.reader?.page.destroy();
    this.reader = undefined;
  }

  private onReader(message: TandemWindowMessage) {
    const reader = this.reader;
    if (reader === undefined) return;
    if (message.type === "close") return this.closeReader();
    if (message.type === "copy") return Electron.clipboard.writeText(reader.text);
    if (message.type !== "height") return;
    const cursor = Electron.screen.getCursorScreenPoint();
    const bounds = reader.page.window.getBounds();
    const room = reader.placed
      ? Electron.screen.getDisplayMatching(bounds).workArea
      : Electron.screen.getDisplayNearestPoint(cursor).workArea;
    const size = {
      width: READER.width,
      height: Math.min(
        READER.maxHeight,
        room.height - READER.margin * 2,
        Math.max(READER.minHeight, message.height + READER.chrome),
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
