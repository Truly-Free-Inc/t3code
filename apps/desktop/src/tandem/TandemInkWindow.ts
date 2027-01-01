import { changeInk, localInk } from "@t3tools/client-runtime/tandem-ink";
import type { TandemCursorStyle } from "@t3tools/contracts/desktopControl";
import type { TandemInkChange, TandemInkMark } from "@t3tools/contracts/tandemSurface";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { TandemWindow, type CreateTandemWindow } from "./TandemWindow.ts";

export class TandemInkWindow {
  marks: readonly TandemInkMark[] = [];
  private readonly pages = new Map<number, TandemWindow>();
  private style: TandemCursorStyle = "named";
  private color = "#4D8EFF";
  private active = false;
  private release: ReturnType<typeof setTimeout> | undefined;
  private watching = false;
  private readonly create: CreateTandemWindow;
  private readonly preload: string;
  private readonly visibility: (visible: boolean) => void;

  constructor(create: CreateTandemWindow, preload: string, visibility: (visible: boolean) => void) {
    this.create = create;
    this.preload = preload;
    this.visibility = visibility;
  }

  configure(style: TandemCursorStyle, color: string) {
    this.style = style;
    this.color = color;
  }

  change(change: TandemInkChange) {
    const was = this.marks.length > 0;
    this.marks = changeInk(this.marks, change);
    this.draw();
    const visible = this.marks.length > 0;
    if (was !== visible) this.visibility(visible);
  }

  pointer(on: boolean) {
    clearTimeout(this.release);
    this.release = undefined;
    this.active = on;
    // Let even a single fast click paint at its destination. Stop following immediately.
    if (!on) {
      // oxlint-disable-next-line effecttsgo/global-timers -- One release per click, cancelled on teardown or the next action.
      this.release = setTimeout(() => {
        this.release = undefined;
        this.draw();
      }, 220);
    }
    this.draw();
  }

  private open(id: number) {
    const page = new TandemWindow(
      this.create,
      this.preload,
      "ink",
      false,
      (message) => {
        if (this.active) return;
        if (message.type === "ink-hover")
          page.window.setIgnoreMouseEvents(!message.on, { forward: true });
        if (message.type === "ink-close") this.change({ op: "ink-clear", id: message.id });
      },
      () => this.pages.delete(id),
    );
    page.window.setIgnoreMouseEvents(true, { forward: true });
    this.pages.set(id, page);
    return page;
  }

  private hide(page: TandemWindow) {
    if (!page.window.isVisible()) return;
    page.hide();
    page.send({ view: "ink", marks: [], closeLabel: m(msg("Close")) });
    page.send({ view: "agent", style: this.style, color: this.color, following: false, at: null });
  }

  private readonly reflow = () => {
    for (const page of this.pages.values()) page.destroy();
    this.pages.clear();
    this.draw();
  };

  private readonly draw = () => {
    const cursorVisible = this.active || this.release !== undefined;
    if (!cursorVisible && this.marks.length === 0) {
      for (const page of this.pages.values()) this.hide(page);
      return;
    }
    const { screen } = Electron;
    if (!this.watching) {
      screen.on("display-added", this.reflow);
      screen.on("display-removed", this.reflow);
      screen.on("display-metrics-changed", this.reflow);
      this.watching = true;
    }
    const displays = screen.getAllDisplays();
    const cursor = screen.getCursorScreenPoint();
    for (const { id, bounds, scaleFactor } of displays) {
      const origin = screen.dipToScreenPoint({ x: bounds.x, y: bounds.y });
      const marks = this.marks
        .filter((mark) => {
          const point = mark.points[0];
          return (
            point &&
            screen.getDisplayNearestPoint(
              screen.screenToDipPoint({ x: Math.round(point.x), y: Math.round(point.y) }),
            ).id === id
          );
        })
        .map((mark) => localInk(mark, origin, scaleFactor));
      const existing = this.pages.get(id);
      if (!cursorVisible && !marks.length) {
        if (existing) this.hide(existing);
        continue;
      }
      const page = existing ?? this.open(id);
      page.window.setIgnoreMouseEvents(true, { forward: true });
      page.move(bounds);
      page.send({ view: "ink", marks, closeLabel: m(msg("Close")) });
      page.send({
        view: "agent",
        style: this.style,
        color: this.color,
        following: this.active,
        at: cursorVisible ? { x: cursor.x - bounds.x, y: cursor.y - bounds.y } : null,
      });
      page.show();
    }
  };

  destroy() {
    clearTimeout(this.release);
    this.release = undefined;
    if (this.watching) {
      Electron.screen.removeListener("display-added", this.reflow);
      Electron.screen.removeListener("display-removed", this.reflow);
      Electron.screen.removeListener("display-metrics-changed", this.reflow);
      this.watching = false;
    }
    for (const page of this.pages.values()) page.destroy();
    this.pages.clear();
    this.active = false;
    if (this.marks.length) this.visibility(false);
    this.marks = [];
  }
}
