import type { StudioHostStatus, StudioTabStatus } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  StudioAutomationError,
  type StudioAutomationBroker,
  type StudioAutomationInvokeInput,
} from "../../../studio/StudioAutomationBroker.ts";
import {
  MAX_RESULT_CHARS,
  getStatus,
  inspectApp,
  listCommands,
  openApp,
  runCommand,
} from "./handlers.ts";
import type { StudioToolError } from "./tools.ts";

const tab: StudioTabStatus = {
  tabId: "studio:1",
  ownerThreadId: "thread-1",
  sharedWith: [],
  appId: "vectorcraft",
  documentPath: "assets/logo.svg",
  dirty: false,
  files: true,
  api: true,
};

const host: StudioHostStatus = { focused: true, tabs: [tab] };

const fakeBroker = (
  answer: (input: StudioAutomationInvokeInput) => Effect.Effect<unknown, StudioAutomationError>,
  hosts: ReadonlyArray<StudioHostStatus> = [host],
) => {
  const calls: Array<StudioAutomationInvokeInput> = [];
  const broker: StudioAutomationBroker["Service"] = {
    connect: () => Stream.empty,
    report: () => Effect.void,
    respond: () => Effect.void,
    invoke: (input) => {
      calls.push(input);
      return answer(input);
    },
    hosts: Effect.succeed(hosts),
  };
  return { broker, calls };
};

const failing = (reason: StudioAutomationError["reason"]) =>
  fakeBroker(() => Effect.fail(new StudioAutomationError({ reason, message: "Window said no." })))
    .broker;

describe("studio tool handlers", () => {
  it.effect("map each broker failure to a sentence with the next step", () =>
    Effect.gen(function* () {
      const messageOf = <A>(effect: Effect.Effect<A, StudioToolError>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      expect(yield* messageOf(listCommands(failing("no-host"), "t", { query: "x" }))).toContain(
        "Ask the user to open The Hub",
      );
      expect(yield* messageOf(listCommands(failing("not-open"), "t", { query: "x" }))).toContain(
        "Call studio_open_app first",
      );
      expect(yield* messageOf(inspectApp(failing("unsupported"), "t", { aspect: "ui" }))).toContain(
        "Call studio_get_status",
      );
      expect(
        yield* messageOf(runCommand(failing("timeout"), "t", { command: "shape.rectangle" })),
      ).toContain("may still have run");
      expect(yield* messageOf(inspectApp(failing("timeout"), "t", { aspect: "ui" }))).toBe(
        "Studio did not answer in time. Call studio_get_status, then retry.",
      );
      expect(yield* messageOf(runCommand(failing("busy"), "t", { command: "x" }))).toBe(
        "Studio has too many requests waiting in that window; nothing was sent. Wait a moment and retry.",
      );
      expect(
        yield* messageOf(runCommand(failing("disconnected"), "t", { command: "x" })),
      ).toContain("may have run");
      expect(yield* messageOf(runCommand(failing("app-error"), "t", { command: "x" }))).toBe(
        "The app refused: Window said no. Check the command id and params with studio_list_commands.",
      );
    }),
  );

  it.effect("opens the app that takes the path and returns the window status", () =>
    Effect.gen(function* () {
      const { broker, calls } = fakeBroker(() => Effect.succeed(tab));
      const opened = yield* openApp(broker, "thread-1", { path: "assets/logo.svg" });
      expect(calls[0]).toMatchObject({
        threadId: "thread-1",
        operation: "open",
        appId: "vectorcraft",
        path: "assets/logo.svg",
      });
      expect(opened.tab).toEqual(tab);
      const refused = yield* openApp(broker, "thread-1", { path: "notes.txt" }).pipe(Effect.flip);
      expect(refused.message).toContain("Pass appId");
    }),
  );

  it.effect("answers the steps agents kept guessing at", () =>
    Effect.gen(function* () {
      // Opening says how to find the app's new-document command.
      const opened = yield* openApp(fakeBroker(() => Effect.succeed(tab)).broker, "t", {
        appId: "vectorcraft",
      });
      expect(opened.next).toContain("'new'");

      // No query lists commands from the start.
      const all = yield* listCommands(
        fakeBroker(() => Effect.succeed([{ id: "a.one" }, { id: "b.two" }])).broker,
        "t",
        {},
      );
      expect(all.commands.map((command) => command.id)).toEqual(["a.one", "b.two"]);

      // An app without a document inspector points at its own inspect commands.
      const missing = yield* inspectApp(
        fakeBroker(() =>
          Effect.fail(
            new StudioAutomationError({
              reason: "app-error",
              message: "unknown method `document.inspect`",
            }),
          ),
        ).broker,
        "t",
        { aspect: "document" },
      ).pipe(Effect.flip);
      expect(missing.reason).toBe("unsupported");
      expect(missing.message).toContain("studio_list_commands");
      expect(missing.message).toContain("inspect");
    }),
  );

  it.effect("refuses a path outside the project before asking any window", () =>
    Effect.gen(function* () {
      const { broker, calls } = fakeBroker(() => Effect.succeed(host));
      for (const path of ["/Users/me/Pictures/a.png", "~/a.png", "C:\\a.png", "art/../../a.png"]) {
        const refused = yield* openApp(broker, "thread-1", { path }).pipe(Effect.flip);
        expect(refused.reason).toBe("invalid-input");
        expect(refused.message).toBe(
          "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
        );
      }
      expect(calls).toEqual([]);
    }),
  );

  it.effect("filters commands by query and says when the list was cut", () =>
    Effect.gen(function* () {
      const commands = Array.from({ length: 60 }, (_, index) => ({
        id: `shape.rect${index}`,
        label: `Rectangle ${index}`,
        menu: ["Object", "Shape"],
        enabled: index % 2 === 0,
      }));
      const { broker, calls } = fakeBroker(() =>
        Effect.succeed({ commands: [...commands, { id: "edit.paste", label: "Paste" }] }),
      );
      const page = yield* listCommands(broker, "t", { query: "RECT", limit: 5 });
      expect(calls[0]).toMatchObject({ operation: "request", method: "engine.commands" });
      expect(page.matched).toBe(60);
      expect(page.commands).toHaveLength(5);
      expect(page.commands[0]).toEqual({
        id: "shape.rect0",
        label: "Rectangle 0",
        menu: "Object > Shape",
        enabled: true,
      });
      expect(page.truncated).toBe(true);
      expect(page.next).toContain("more specific query");
      const byMenu = yield* listCommands(broker, "t", { query: "object > shape" });
      expect(byMenu.commands).toHaveLength(40);
      // An id is passed back to studio_run_command, so a long one stays whole; only hints are cut.
      const longId = `plugin.${"x".repeat(200)}`;
      const long = yield* listCommands(
        fakeBroker(() => Effect.succeed([{ id: longId, params: "y".repeat(400) }])).broker,
        "t",
        { query: "plugin" },
      );
      expect(long.commands[0]?.id).toBe(longId);
      expect(long.commands[0]?.params).toHaveLength(160);
      expect(long.next).toContain("exact id");
      // Searching the exact id gives that command's whole hint.
      const exact = yield* listCommands(
        fakeBroker(() => Effect.succeed([{ id: "shape.add", params: "y".repeat(400) }])).broker,
        "t",
        { query: "shape.add" },
      );
      expect(exact.commands[0]?.params).toHaveLength(400);
      expect(exact.next).toBeUndefined();
    }),
  );

  it.effect("bounds long JSON results and marks them truncated", () =>
    Effect.gen(function* () {
      const huge = {
        layers: Array.from({ length: 5_000 }, (_, index) => ({ name: `layer ${index}` })),
      };
      const { broker, calls } = fakeBroker(() => Effect.succeed(huge));
      const inspected = yield* inspectApp(broker, "t", { aspect: "document" });
      expect(calls[0]).toMatchObject({ method: "document.inspect" });
      expect(inspected.truncated).toBe(true);
      const data = "data" in inspected ? inspected.data : undefined;
      expect(typeof data).toBe("string");
      expect(String(data).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      const ran = yield* runCommand(broker, "t", { command: "document.export" });
      expect(calls[1]).toMatchObject({
        method: "engine.execute",
        params: { command: "document.export", params: {} },
      });
      expect(ran.truncated).toBe(true);
      const small = yield* runCommand(fakeBroker(() => Effect.succeed({ ok: true })).broker, "t", {
        command: "x",
      });
      expect(small).toEqual({ result: { ok: true }, truncated: false });
    }),
  );

  it.effect("returns a screenshot from any of the app's base64 keys", () =>
    Effect.gen(function* () {
      const png = Buffer.alloc(24);
      png.writeUInt32BE(0x89504e47, 0);
      png.writeUInt32BE(0x0d0a1a0a, 4);
      png.writeUInt32BE(0x49484452, 12);
      png.writeUInt32BE(640, 16);
      png.writeUInt32BE(480, 20);
      const { broker, calls } = fakeBroker(() =>
        Effect.succeed({ pngBase64: png.toString("base64") }),
      );
      const shot = yield* inspectApp(broker, "t", { aspect: "screenshot" });
      expect(calls[0]).toMatchObject({ method: "ui.screenshot", params: { data: true } });
      expect(shot.screenshot).toMatchObject({ mimeType: "image/png", width: 640, height: 480 });
      const none = yield* inspectApp(fakeBroker(() => Effect.succeed({})).broker, "t", {
        aspect: "screenshot",
      }).pipe(Effect.flip);
      expect(none.reason).toBe("unsupported");
      const huge = png.toString("base64") + "A".repeat(MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH);
      const tooLarge = yield* inspectApp(
        fakeBroker(() => Effect.succeed({ png: huge })).broker,
        "t",
        {
          aspect: "screenshot",
        },
      ).pipe(Effect.flip);
      expect(tooLarge.reason).toBe("too-large");
      expect(tooLarge.message).toContain("640x480");
      expect(tooLarge.message).toContain("aspect document");
    }),
  );

  it.effect("adds a screenshot to a command's result only when asked to look", () =>
    Effect.gen(function* () {
      const png = Buffer.alloc(24);
      png.writeUInt32BE(0x89504e47, 0);
      png.writeUInt32BE(0x49484452, 12);
      png.writeUInt32BE(320, 16);
      png.writeUInt32BE(200, 20);
      const { broker, calls } = fakeBroker((input) =>
        Effect.succeed(input.method === "ui.screenshot" ? { png: png.toString("base64") } : "ok"),
      );
      const plain = yield* runCommand(broker, "t", { command: "shape.ellipse" });
      expect(plain).toEqual({ result: "ok", truncated: false });
      expect(calls.map((call) => call.method)).toEqual(["engine.execute"]);

      const looked = yield* runCommand(broker, "t", { command: "shape.ellipse", look: true });
      expect(calls.map((call) => call.method)).toEqual([
        "engine.execute",
        "engine.execute",
        "ui.screenshot",
      ]);
      expect(looked).toMatchObject({
        screenshot: { mimeType: "image/png", width: 320, height: 200 },
      });

      // The command ran, so a failed screenshot is a note rather than the call's failure.
      const blind = yield* runCommand(
        fakeBroker((input) =>
          input.method === "ui.screenshot"
            ? Effect.fail(new StudioAutomationError({ reason: "timeout", message: "Slow." }))
            : Effect.succeed("ok"),
        ).broker,
        "t",
        { command: "shape.ellipse", look: true },
      );
      expect(blind.result).toBe("ok");
      expect(blind).not.toHaveProperty("screenshot");
      expect(blind.next).toMatch(/^No screenshot: /);
    }),
  );

  it.effect("passes saveTo to the window and reports what became of the file", () =>
    Effect.gen(function* () {
      const reply = {
        result: { dataBase64: "[6 bytes, saved to art/logo.svg]", bytes: 6 },
        saveTo: { status: "saved", path: "art/logo.svg", bytes: 6 },
      };
      const { broker, calls } = fakeBroker(() => Effect.succeed(reply));
      const saved = yield* runCommand(broker, "t", {
        command: "document.export",
        params: { format: "svg" },
        saveTo: "art/logo.svg",
      });
      expect(calls[0]).toMatchObject({
        method: "engine.execute",
        params: { command: "document.export", params: { format: "svg" } },
        saveTo: "art/logo.svg",
      });
      expect(saved).toEqual({ ...reply, truncated: false });

      const declined = yield* runCommand(
        fakeBroker(() =>
          Effect.succeed({ result: {}, saveTo: { status: "declined", path: "a.svg" } }),
        ).broker,
        "t",
        { command: "document.export", saveTo: "a.svg" },
      );
      expect(declined.next).toContain("declined");

      const noData = yield* runCommand(
        fakeBroker(() => Effect.succeed({ result: { ok: true }, saveTo: { status: "no-data" } }))
          .broker,
        "t",
        { command: "file.save", saveTo: "a.svg" },
      );
      expect(noData.saveTo).toEqual({ status: "no-data" });
      expect(noData.next).toContain("without saveTo");

      // A window without saveTo answers with the plain result: never claim a save.
      const old = yield* runCommand(fakeBroker(() => Effect.succeed({ ok: true })).broker, "t", {
        command: "document.export",
        saveTo: "a.svg",
      });
      expect(old.saveTo).toBeUndefined();
      expect(old.next).toContain("update The Hub");

      const outside = yield* runCommand(broker, "t", { command: "x", saveTo: "/etc/a.svg" }).pipe(
        Effect.flip,
      );
      expect(outside.reason).toBe("invalid-input");
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("reads the calling thread's own and shared tabs from the hosts' last reports", () =>
    Effect.gen(function* () {
      const shared = {
        ...tab,
        tabId: "studio:2",
        ownerThreadId: "thread-2",
        sharedWith: ["thread-1"],
      };
      const others = { ...tab, tabId: "studio:3", ownerThreadId: "thread-3" };
      const reports: ReadonlyArray<StudioHostStatus> = [
        { focused: true, tabs: [tab, others] },
        { focused: false, tabs: [shared] },
      ];
      const broker = fakeBroker(() => Effect.die("unused"), reports).broker;
      const status = yield* getStatus(broker, "thread-1", {});
      expect(status).toEqual({ tabs: [tab, shared], truncated: false });
      const third = yield* getStatus(broker, "thread-3", {});
      expect(third.tabs).toEqual([others]);
      const stranger = yield* getStatus(broker, "thread-4", {});
      expect(stranger).toMatchObject({
        tabs: [],
        next: "This thread has no Studio tab. Call studio_open_app.",
      });
      const empty = yield* getStatus(
        fakeBroker(() => Effect.die("unused"), []).broker,
        "thread-1",
        {},
      );
      expect(empty.next).toContain("Ask the user to open The Hub");
    }),
  );
});
