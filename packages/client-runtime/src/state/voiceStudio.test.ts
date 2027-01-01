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

it("keeps the full private brief in settings and out of thread requests", async () => {
  const brief = {
    voice: "af_heart" as const,
    version: 2,
    description: "  Warm, grounded, confident…\n10% brisker 🎙️ ",
    language: "English",
    accent: "General American",
  };
  const requests: string[] = [];
  const request = async (input: import("@t3tools/contracts/voiceStudio").VoiceCommand) => {
    requests.push(input.op);
    if (input.op === "readBrief") return brief;
    if (input.op === "saveBrief") return { ...input, version: input.version + 1 };
    if (input.op === "list") return { jobs: [] };
    return {
      voice: brief.voice,
      voices: [brief.voice],
      version: 1,
      release: "1",
      live: false,
      tandem: false,
    };
  };
  const thread = voiceSession(request, () => null, "thread");
  await thread.run({ op: "status" });
  expect(requests).toEqual(["status", "list"]);
  const settings = voiceSession(request, () => null);
  await settings.run({ op: "status" });
  expect(settings.snapshot().brief).toEqual(brief);
  const refined = brief.description + "Slightly warmer, less vocal fry, 10% brisker.";
  settings.editBrief("description", refined);
  const edit = settings.snapshot().edited;
  if (!edit) throw new Error("Expected a draft");
  await settings.run({ ...edit, op: "saveBrief" });
  expect(settings.snapshot().brief).toMatchObject({ ...brief, version: 3, description: refined });
  expect(settings.snapshot().edited).toBeUndefined();
});

it("carries refinements losslessly and uses an explicitly selected profile for synthesis", async () => {
  const { designText, speechCommand } = await import("./voiceStudio.ts");
  expect(designText("Warm, friendly.  ", "10% brisker")).toBe("Warm, friendly.  \n10% brisker");
  expect(speechCommand("thread", "key", "hello", "af_heart", "profile")).toEqual({
    op: "clone",
    thread: "thread",
    profile: "profile",
    key: "key",
    text: "hello",
  });
});
