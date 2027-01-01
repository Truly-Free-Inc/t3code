import { describe, expect, it } from "@effect/vitest";
import { voiceSession } from "./voiceStudio.ts";

describe("Voice Studio private media", () => {
  it("drops private preferences when access is revoked", async () => {
    let allowed = true;
    const session = voiceSession(
      async () => {
        if (!allowed) throw new Error("Access denied");
        return {
          voice: "af_heart",
          voices: ["af_heart"],
          version: 1,
          release: "one",
          tandem: true,
          live: true,
        };
      },
      () => null,
    );
    await session.run({ op: "status" });
    expect(session.snapshot().status?.tandem).toBe(true);
    allowed = false;
    await session.run({ op: "status" });
    expect(session.snapshot().status).toBeUndefined();
  });

  it("never sends a recording after closing a panel with a ticket pending", async () => {
    const { promise, resolve } = Promise.withResolvers<{ ticket: string }>();
    let sent = false;
    const session = voiceSession(
      async (input) => (input.op === "upload" ? promise : { jobs: [] }),
      () => "https://relay.example",
      "thread",
      async () => {
        sent = true;
        return new Response();
      },
    );
    const close = session.subscribe(() => {});
    const transfer = session.upload("key", new ArrayBuffer(2));
    close();
    resolve({ ticket: "one-shot" });
    await expect(transfer).rejects.toThrow();
    expect(sent).toBe(false);
  });
});
