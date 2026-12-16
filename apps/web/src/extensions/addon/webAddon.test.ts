// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test builds an add-on on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test builds an add-on on disk.
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { buildAddon } from "../../../../../scripts/lib/addon-build";
import { publishWebHostModules } from "./hostModules";
import { webAddonExtension } from "./webAddon";

const FIXTURE = NodePath.resolve(
  import.meta.dirname,
  "../../../../../packages/extension-api/fixtures/example",
);

describe("the example extension's web module, built as an add-on", () => {
  let dir: string;
  let module: Readonly<Record<string, unknown>>;

  beforeAll(async () => {
    dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-web-addon-"));
    await buildAddon({ extensionDir: FIXTURE, outDir: dir, id: "example", truhubVersion: "0.0.0" });
    publishWebHostModules();
    const code = NodeFS.readFileSync(NodePath.join(dir, "web.js"));
    module = await import(
      /* @vite-ignore */ `data:text/javascript;base64,${code.toString("base64")}`
    );
  });

  afterAll(() => {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  it("brings its own contracts and registers its mode, routes and command", () => {
    const { contracts, extension } = webAddonExtension("example", module);
    expect([...contracts.rpcs.requests.keys()].toSorted()).toEqual([
      "ext.example.ping",
      "ext.example.rename",
    ]);
    expect(extension.mode?.routes.map((route) => route.path)).toEqual(["", "people/$name"]);
    expect(extension.commands.map((command) => command.id)).toEqual(["open"]);
  });

  it("refuses a module that is not the extension the server reported", () => {
    expect(() => webAddonExtension("work", module)).toThrow(/does not export/u);
    expect(() => webAddonExtension("example", {})).toThrow(/does not export/u);
  });
});
