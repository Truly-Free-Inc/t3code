import { describe, expect, it } from "vite-plus/test";
import { allowedVoiceSession } from "./voiceStudio.ts";

describe("Voice Studio owner association", () => {
  it("never treats a broad pairing or external agent as the bound owner", () => {
    const pilot = { account: "owner", sessions: ["approved"] };
    expect(allowedVoiceSession(pilot, "owner", "approved", "paired")).toBe(true);
    expect(allowedVoiceSession(pilot, "owner", "other", "paired")).toBe(false);
    expect(allowedVoiceSession(pilot, "owner", "approved", "mcp-client")).toBe(false);
    expect(allowedVoiceSession(pilot, "changed", "approved", "desktop-bootstrap")).toBe(false);
  });
});

import * as Schema from "effect/Schema";
import { VoiceCommand, VoiceAgentResult } from "@t3tools/contracts/voiceStudio";
import { audioAttachments } from "./voiceStudio.ts";
const isAgentResult = Schema.is(VoiceAgentResult);
it("accepts natural language as supplied and requires permission for a private reference", () => {
  const decode = Schema.decodeUnknownSync(VoiceCommand);
  const design = {
    op: "design",
    thread: "t",
    key: "k",
    takes: 2,
    seed: 45,
    engine: "vox",
    description: "Warm…\n10% brisker",
    language: "English (US)",
    accent: "General American",
    text: "Read aloud",
  };
  expect(decode(design)).toEqual(design);
  expect(() => decode({ ...design, takes: 4 })).toThrow();
  expect(() =>
    decode({
      op: "lock",
      thread: "t",
      engine: "turbo",
      name: "Voice",
      source: { take: "11111111-1111-4111-8111-111111111111" },
      consent: false,
    }),
  ).toThrow();
  expect(isAgentResult({ description: "private", transcript: "private" })).toBe(false);
});
it("offers only audio files in the current thread for reference locking", () => {
  expect(
    audioAttachments([
      { type: "file", id: "a", name: "record.m4a", mimeType: "audio/mp4" },
      { type: "file", id: "b", name: "fake.wav", mimeType: "text/plain" },
    ]),
  ).toEqual([{ id: "a", name: "record.m4a" }]);
});
