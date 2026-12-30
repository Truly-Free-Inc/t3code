// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, t3code/no-global-process-runtime -- A standalone Electron script.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { TandemSurfaceEvent } from "@t3tools/contracts/tandemSurface";
import * as Electron from "electron";

import { TandemWindows } from "../src/tandem/TandemWindows.ts";

const shots = process.env.TANDEM_SMOKE_SHOTS!;
const onWindows = process.platform === "win32";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail === "" ? "" : JSON.stringify(detail)}`);
};
const until = async (name: string, test: () => boolean) => {
  for (let tries = 0; tries < 100 && !test(); tries += 1) await sleep(50);
  check(name, test());
};

async function loadUser32() {
  const { DataType, load, open } = await import("ffi-rs");
  open({ library: "user32", path: "user32.dll" });
  const call = (
    funcName: string,
    retType: number,
    ...paramsValue: ReadonlyArray<number | bigint>
  ) =>
    load({
      library: "user32",
      funcName,
      retType,
      paramsType: paramsValue.map((value) =>
        typeof value === "bigint" ? DataType.BigInt : DataType.I32,
      ),
      paramsValue: [...paramsValue],
    });
  const pixels = (point: Electron.Point) => Electron.screen.dipToScreenPoint(point);
  return {
    moveTo: (point: Electron.Point) => {
      const { x, y } = pixels(point);
      call("SetCursorPos", DataType.Boolean, x, y);
    },
    /** The window a click there would reach. */
    windowAt: (point: Electron.Point) => {
      const { x, y } = pixels(point);
      const packed = (BigInt(y) << 32n) | BigInt.asUintN(32, BigInt(x));
      const hit = call("WindowFromPoint", DataType.BigInt, packed) as unknown as bigint;
      return call("GetAncestor", DataType.BigInt, hit, 2) as unknown as bigint;
    },
    button: (down: boolean) => call("mouse_event", DataType.Void, down ? 2 : 4, 0, 0, 0, 0n),
  };
}

const handleOf = (window: Electron.BrowserWindow) =>
  window.getNativeWindowHandle().readBigUInt64LE();
const middleOf = ({ x, y, width, height }: Electron.Rectangle) => ({
  x: Math.round(x + width / 2),
  y: Math.round(y + height / 2),
});

async function main() {
  const user = onWindows ? await loadUser32() : undefined;
  const primary = Electron.screen.getPrimaryDisplay();
  if (user !== undefined) user.moveTo(middleOf(primary.workArea));
  const area = Electron.screen.getDisplayNearestPoint(
    Electron.screen.getCursorScreenPoint(),
  ).workArea;
  console.log("displays", JSON.stringify(Electron.screen.getAllDisplays()));

  const theirs = new Electron.BrowserWindow({ ...area, show: false });
  await theirs.loadURL(
    "data:text/html,<body style='background:linear-gradient(90deg,%23fff,%23789);font:20px sans-serif'><p>The user's own app</p><textarea autofocus rows=8 cols=60></textarea>",
  );
  if (onWindows) theirs.show();
  else theirs.showInactive();
  theirs.moveTop();
  await sleep(500);

  const made: Electron.BrowserWindow[] = [];
  const events: TandemSurfaceEvent[] = [];
  const shown = (id: string) =>
    events.some((event) => event.event === "card-shown" && event.cardId === id);
  const tandem = new TandemWindows(
    process.platform,
    (options) => {
      const window = new Electron.BrowserWindow(options);
      made.push(window);
      return window;
    },
    NodePath.join(__dirname, "tandem-preload.cjs"),
    (event) => events.push(event),
  );
  const shoot = async (name: string) => {
    await sleep(400);
    if (onWindows) {
      const { size, scaleFactor } = Electron.screen.getPrimaryDisplay();
      const [screen] = await Electron.desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: {
          width: Math.round(size.width * scaleFactor),
          height: Math.round(size.height * scaleFactor),
        },
      });
      await NodeFSP.writeFile(
        NodePath.join(shots, `${name}-${process.env.TANDEM_SMOKE_SCALE}x.png`),
        screen!.thumbnail.toPNG(),
      );
      return screen!.thumbnail;
    }
    for (const [at, window] of made.entries()) {
      if (window.isDestroyed() || !window.isVisible()) continue;
      const image = await window.webContents.capturePage();
      await NodeFSP.writeFile(NodePath.join(shots, `${name}-${at}.png`), image.toPNG());
    }
    return undefined;
  };

  check("no session, no card", !tandem.handle({ op: "session-pill" }).ok);
  tandem.handle({ op: "voice", session: true });
  const [pill, composer, cards] = made as [
    Electron.BrowserWindow,
    Electron.BrowserWindow,
    Electron.BrowserWindow,
  ];
  tandem.handle({ op: "status", working: true, text: "Working" });
  tandem.handle({
    op: "card",
    card: {
      id: "answer",
      kind: "answer",
      text: "The invoice from Tuesday is for $412. It is due on the 14th.",
      anchor: { kind: "cursor" },
    },
  });
  tandem.handle({
    op: "card",
    card: {
      id: "status",
      kind: "status",
      text: "Reading your calendar",
      anchor: { kind: "cursor" },
    },
  });
  tandem.handle({
    op: "card",
    card: {
      id: "approval",
      kind: "approval",
      text: "Say yes to send it.",
      anchor: { kind: "cursor" },
      approval: {
        id: "approval",
        bubbleId: "bubble",
        action: "send",
        what: "I'll be ten minutes late.",
        to: "Sam",
        version: 1,
      },
    },
  });
  for (const id of ["answer", "status", "approval"])
    await until(`card ${id} shown`, () => shown(id));
  check("listening is off", events[0]?.event === "listening", events[0]);
  const { x, y, width } = pill.getBounds();
  check("the pill is as wide as it looks", width === 184, pill.getBounds());
  const over = cards.getBounds();
  check(
    "the cards cover the free area",
    (["x", "y", "width", "height"] as const).every(
      (side) => Math.abs(over[side] - area[side]) <= 1,
    ),
    [over, area],
  );
  if (user !== undefined) {
    check("the user's app keeps the keyboard", theirs.isFocused());
    check("clicks go through the cards", user.windowAt(middleOf(area)) === handleOf(theirs));
    check(
      "clicks reach the pill",
      user.windowAt(middleOf({ ...pill.getBounds(), height: 36 })) === handleOf(pill),
    );
    tandem.handle({ op: "pointer-passthrough", on: true });
    check(
      "clicks just under the pill go through",
      user.windowAt({ x: x + 92, y: y + 37 }) === handleOf(theirs),
    );
    check(
      "the agent's clicks go through the pill",
      user.windowAt(middleOf({ ...pill.getBounds(), height: 36 })) === handleOf(theirs),
    );
    tandem.handle({ op: "pointer-passthrough", on: false });
    check(
      "and the user's don't again",
      user.windowAt(middleOf({ ...pill.getBounds(), height: 36 })) === handleOf(pill),
    );
  }
  for (const theme of ["light", "dark"] as const) {
    Electron.nativeTheme.themeSource = theme;
    const seen = await shoot(`cards-${theme}`);
    if (seen !== undefined && theme === "dark") {
      const at = Electron.screen.dipToScreenPoint({
        x: pill.getBounds().x + 60,
        y: pill.getBounds().y + 5,
      });
      const [blue = 255] = seen.crop({ ...at, width: 1, height: 1 }).toBitmap();
      check("a screen share sees the pill", blue < 80, blue);
    }
  }
  for (const cardId of ["answer", "status", "approval"])
    tandem.handle({ op: "card-clear", cardId });
  check("no cards, no window over the screen", !cards.isVisible());

  if (user !== undefined) {
    const drop = { x: area.x + 150, y: area.y + 300 };
    user.moveTo(middleOf({ ...pill.getBounds(), height: 36 }));
    await sleep(100);
    user.button(true);
    await sleep(100);
    for (const share of [0.3, 0.6, 1]) {
      const from = middleOf({ ...pill.getBounds(), height: 36 });
      user.moveTo({ x: from.x + (drop.x - from.x) * share, y: from.y + (drop.y - from.y) * share });
      await sleep(100);
    }
    user.button(false);
    await sleep(200);
    const landed = middleOf({ ...pill.getBounds(), height: 36 });
    check(
      "the pill can be dragged",
      Math.abs(landed.x - drop.x) < 4 && Math.abs(landed.y - drop.y) < 4,
      [landed, drop],
    );
    check("dragging leaves the keyboard alone", theirs.isFocused());

    user.moveTo(landed);
    await sleep(700);
    user.button(true);
    user.button(false);
    await until("a click on the pill opens the composer", () => composer.isVisible());
    await until("the composer has the keyboard", () => composer.isFocused());
    await composer.webContents.insertText("Reply to Sam that I'll be late");
    await shoot("composer");
    composer.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
    composer.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
    await until("Enter sends it", () => events.some((event) => event.event === "prompt"));
    check("the pill is back", pill.isVisible() && !composer.isVisible());
    await until("the user's app has the keyboard back", () => theirs.isFocused());
  }

  tandem.handle({
    op: "reader",
    title: "Tuesday's invoice",
    text: "It lists twelve items.\n\n".repeat(20).trim(),
  });
  await until("the reader opens", () => shown("reader"));
  check("opening the reader leaves the keyboard alone", !onWindows || theirs.isFocused());
  await shoot("reader");
  tandem.reset();
  check(
    "nothing is left",
    made.every((window) => window.isDestroyed()),
  );
}

void Electron.app.whenReady().then(async () => {
  Electron.app.dock?.hide();
  try {
    await main();
  } catch (cause) {
    failed += 1;
    console.error(cause);
  }
  console.log(failed === 0 ? "All passed" : `${failed} failed`);
  Electron.app.exit(failed === 0 ? 0 : 1);
});
