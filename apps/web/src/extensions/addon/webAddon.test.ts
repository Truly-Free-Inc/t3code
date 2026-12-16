// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test builds an add-on on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test builds an add-on on disk.
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { addonFileHash } from "@t3tools/contracts";
import { EXTENSION_API_VERSION } from "@t3tools/extension-api";

import {
  buildAddon,
  generateAddonKeyPair,
  signAddonManifest,
} from "../../../../../scripts/lib/addon-build";
import { publishWebHostModules } from "./hostModules";
import { fetchAddonFile, verifyWebAddon, webAddonExtension, type WebAddonFiles } from "./webAddon";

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

describe("the renderer's own check of the add-on's web files", () => {
  const VERSION = "0.0.0-web-test";
  let dir: string;
  let keys: Awaited<ReturnType<typeof generateAddonKeyPair>>;
  let files: WebAddonFiles;
  let advertised: { id: string; manifestSha256: string; truhubVersion: string };

  beforeAll(async () => {
    dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-web-addon-verify-"));
    await buildAddon({ extensionDir: FIXTURE, outDir: dir, id: "example", truhubVersion: VERSION });
    keys = await generateAddonKeyPair();
    const read = (name: string) => new Uint8Array(NodeFS.readFileSync(NodePath.join(dir, name)));
    const manifest = read("manifest.json");
    files = {
      manifest,
      signature: await signAddonManifest(manifest, keys.privateKey),
      webJs: read("web.js"),
      webCss: read("web.css"),
    };
    advertised = {
      id: "example",
      manifestSha256: await addonFileHash(manifest),
      truhubVersion: VERSION,
    };
  });

  afterAll(() => {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  it("accepts the advertised, signed generation", async () => {
    expect(EXTENSION_API_VERSION).toBeGreaterThan(0);
    await expect(
      verifyWebAddon(advertised, files, keys.publicKey, VERSION),
    ).resolves.toBeUndefined();
  });

  it("refuses anything else before it runs", async () => {
    const other = await generateAddonKeyPair();
    const tampered = new Uint8Array(files.webJs);
    tampered[0] = tampered[0]! ^ 1;
    for (const [attempt, pattern] of [
      [() => verifyWebAddon(advertised, files, other.publicKey, VERSION), /bad-signature/u],
      [() => verifyWebAddon(advertised, files, "", VERSION), /no add-on key/u],
      [
        () => verifyWebAddon(advertised, { ...files, webJs: tampered }, keys.publicKey, VERSION),
        /hash-mismatch web.js/u,
      ],
      [
        () =>
          verifyWebAddon(
            advertised,
            { ...files, webCss: new Uint8Array() },
            keys.publicKey,
            VERSION,
          ),
        /hash-mismatch web.css/u,
      ],
      [
        () =>
          verifyWebAddon(
            { ...advertised, manifestSha256: "0".repeat(64) },
            files,
            keys.publicKey,
            VERSION,
          ),
        /wrong-digest/u,
      ],
      [
        () => verifyWebAddon({ ...advertised, id: "work" }, files, keys.publicKey, VERSION),
        /wrong-id/u,
      ],
      [() => verifyWebAddon(advertised, files, keys.publicKey, "0.0.1"), /not 0.0.1/u],
    ] as const) {
      await expect(attempt()).rejects.toThrow(pattern);
    }
  });

  it("fetches each file from its server only, refusing redirects", async () => {
    const answered = (body: BodyInit, url: string) =>
      Object.defineProperty(new Response(body), "url", { value: url });
    const fetch = vi.fn(async (input: URL | RequestInfo, _init?: RequestInit) =>
      answered(new Uint8Array([1, 2]), String(input)),
    );
    vi.stubGlobal("fetch", fetch);
    try {
      const bytes = await fetchAddonFile("https://server.example/", "a".repeat(64), "web.js", {});
      expect([...bytes]).toEqual([1, 2]);
      const [url, init] = fetch.mock.calls[0]!;
      expect(String(url)).toBe(`https://server.example/api/trucode/addon/${"a".repeat(64)}/web.js`);
      expect(init?.redirect).toBe("error");

      fetch.mockImplementationOnce(async () => answered("", "https://elsewhere.example/web.js"));
      await expect(
        fetchAddonFile("https://server.example/", "a".repeat(64), "web.js", {}),
      ).rejects.toThrow(/another origin/u);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
