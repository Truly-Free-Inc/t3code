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
