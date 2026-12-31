// oxlint-disable effecttsgo/node-builtin-import -- Writes real executables in a temporary app folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { giveOwnProgramIds } from "./macos-after-pack.ts";

const ELECTRONS_ID = Buffer.from("4c4c44a755553144a134f395154c59c7", "hex");
const ARM64 = 0x0100000c;
const X64 = 0x01000007;

/** A Mach-O executable with one other load command before its ID, as from a linker. */
function executable(cpuType: number): Buffer {
  const file = Buffer.alloc(88, 0xee);
  file.writeUInt32LE(0xfeedfacf, 0);
  file.writeUInt32LE(cpuType, 4);
  file.writeUInt32LE(2, 16);
  file.writeUInt32LE(0x32, 32);
  file.writeUInt32LE(24, 36);
  file.writeUInt32LE(0x1b, 56);
  file.writeUInt32LE(24, 60);
  ELECTRONS_ID.copy(file, 64);
  return file;
}

function universal(): Buffer {
  const file = Buffer.alloc(300);
  file.writeUInt32BE(0xcafebabe, 0);
  file.writeUInt32BE(2, 4);
  file.writeUInt32BE(100, 16);
  file.writeUInt32BE(200, 36);
  executable(X64).copy(file, 100);
  executable(ARM64).copy(file, 200);
  return file;
}

/** Packs an app with one helper, and returns the IDs its two executables end up with. */
async function packed(appId: string, make: () => Buffer = () => executable(ARM64)) {
  const appOutDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-mac-after-pack-"));
  try {
    const helper = "The Hub.app/Contents/Frameworks/The Hub Helper.app";
    const apps = [
      ["The Hub.app", "The Hub", appId],
      [helper, "The Hub Helper", `${appId}.helper`],
    ] as const;
    for (const [app, name, bundleId] of apps) {
      const contents = NodePath.join(appOutDir, app, "Contents");
      await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(contents, "MacOS", name), make(), { mode: 0o755 });
      await NodeFSP.writeFile(
        NodePath.join(contents, "Info.plist"),
        `<plist><dict>\n<key>CFBundleExecutable</key>\n<string>${name}</string>\n` +
          `<key>CFBundleIdentifier</key>\n<string>${bundleId}</string>\n</dict></plist>`,
      );
    }
    await giveOwnProgramIds({ appOutDir, packager: { appInfo: { productFilename: "The Hub" } } });
    const files = apps.map(([app, name]) => NodePath.join(appOutDir, app, "Contents/MacOS", name));
    expect((await NodeFSP.stat(files[0]!)).mode & 0o777).toBe(0o755);
    return await Promise.all(files.map((file) => NodeFSP.readFile(file)));
  } finally {
    await NodeFSP.rm(appOutDir, { recursive: true, force: true });
  }
}

const idAt = (file: Buffer, start = 0) => file.toString("hex", start + 64, start + 80);

describe("giveOwnProgramIds", () => {
  // macOS mixed up the Local Network permission of apps with the same ID, and refused The Hub's.
  it("gives each app and helper its own ID, the same in every build, and changes nothing else", async () => {
    const [app, helper] = await packed("com.example.hub");
    const [again] = await packed("com.example.hub");
    const [other] = await packed("com.example.hub-test");
    const ids = [app!, helper!, other!].map((file) => idAt(file));
    expect(new Set([...ids, ELECTRONS_ID.toString("hex")]).size).toBe(4);
    expect(idAt(again!)).toBe(ids[0]);

    ELECTRONS_ID.copy(app!, 64);
    expect(app).toEqual(executable(ARM64));
  });

  it("gives each architecture of a universal app its own", async () => {
    const [app] = await packed("com.example.hub", universal);
    const [arm64] = await packed("com.example.hub");
    expect(idAt(app!, 200)).toBe(idAt(arm64!));
    expect(idAt(app!, 100)).not.toBe(idAt(app!, 200));
    expect(idAt(app!, 100)).not.toBe(ELECTRONS_ID.toString("hex"));
  });
});
