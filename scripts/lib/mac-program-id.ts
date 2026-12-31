// oxlint-disable effecttsgo/node-builtin-import -- Hashing is synchronous here, inside one buffer edit.
import * as NodeCrypto from "node:crypto";

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const LC_UUID = 0x1b;
const MACH_HEADER_64_BYTES = 32;

/** The same app gets the same ID in every version, and each architecture has its own, as from a linker. */
function programId(bundleId: string, cpuType: number): Buffer {
  const id = NodeCrypto.createHash("sha256").update(`${bundleId}/${cpuType}`).digest();
  // RFC 9562 version 8: an ID made by the application's own rule.
  id.writeUInt8((id.readUInt8(6) & 0x0f) | 0x80, 6);
  id.writeUInt8((id.readUInt8(8) & 0x3f) | 0x80, 8);
  return id.subarray(0, 16);
}

/** Every program in `file`, a Mach-O executable: where it starts and which ID it has. */
function programs(file: Buffer): ReadonlyArray<{ readonly cpuType: number; readonly id: Buffer }> {
  const starts =
    file.readUInt32BE(0) === FAT_MAGIC
      ? Array.from({ length: file.readUInt32BE(4) }, (_, index) =>
          file.readUInt32BE(16 + index * 20),
        )
      : [0];
  return starts.map((start) => {
    if (file.readUInt32LE(start) !== MH_MAGIC_64) throw new Error("Not a 64-bit Mach-O executable");
    let command = start + MACH_HEADER_64_BYTES;
    for (let left = file.readUInt32LE(start + 16); left > 0; left--) {
      if (file.readUInt32LE(command) === LC_UUID) {
        return {
          cpuType: file.readUInt32LE(start + 4),
          id: file.subarray(command + 8, command + 24),
        };
      }
      command += file.readUInt32LE(command + 4);
    }
    throw new Error("The Mach-O executable has no LC_UUID");
  });
}

/** Gives a Mach-O executable the ID of the app it belongs to, in place. This voids its signature. */
export function setProgramId(file: Buffer, bundleId: string): void {
  for (const { cpuType, id } of programs(file)) id.set(programId(bundleId, cpuType));
}
