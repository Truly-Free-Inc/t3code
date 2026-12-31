import { DEFAULT_SPEECH_MODEL_ID } from "@t3tools/shared/speech";
import { describe, expect, it } from "vite-plus/test";

import {
  tandemHearingModel,
  tandemSpeechModelStatus,
  tandemReplyEngineChoice,
  tandemReplyEngineOptions,
  tandemReplyEnginePatch,
  tandemVoiceLabel,
  tandemVoicePreviewInput,
} from "./tandemVoice.ts";

const gemini = {
  allowed: true,
  providers: [
    {
      provider: "gemini_live",
      label: "Gemini Live",
      defaultModel: "m",
      allowedModels: [],
      authMode: "relay" as const,
      maxSessionSeconds: null,
      privacyNotice: "Audio goes to Google.",
      userMonthlyLimitCents: null,
      userSpentCents: 0,
    },
  ],
};

describe("tandemReplyEngineOptions", () => {
  it("offers Apple, Kokoro, and Orpheus on a Mac, and Gemini Live only when TruSphere allows it", () => {
    expect(tandemReplyEngineOptions("darwin", null).map((option) => option.id)).toEqual([
      "apple",
      "kokoro",
      "orpheus",
    ]);
    expect(tandemReplyEngineOptions("darwin", gemini).map((option) => option.id)).toEqual([
      "apple",
      "kokoro",
      "orpheus",
      "gemini_live",
    ]);
  });

  it("offers Kokoro and Orpheus on Windows, which has no Apple voice or pill", () => {
    expect(tandemReplyEngineOptions("win32", gemini).map((option) => option.id)).toEqual([
      "kokoro",
      "orpheus",
    ]);
  });
});

describe("tandemReplyEngineChoice", () => {
  it("shows Gemini Live while it is chosen and still allowed, else the reply engine", () => {
    const settings = {
      desktopControlVoiceProvider: "gemini_live",
      tandemVoiceEngine: "kokoro",
    } as const;
    expect(tandemReplyEngineChoice("darwin", settings, gemini)).toBe("gemini_live");
    expect(tandemReplyEngineChoice("darwin", settings, null)).toBe("kokoro");
    const apple = { desktopControlVoiceProvider: "apple", tandemVoiceEngine: "apple" } as const;
    expect(tandemReplyEngineChoice("darwin", apple, null)).toBe("apple");
    expect(tandemReplyEngineChoice("win32", apple, null)).toBe("kokoro");
    const orpheus = { desktopControlVoiceProvider: "apple", tandemVoiceEngine: "orpheus" } as const;
    expect(tandemReplyEngineChoice("darwin", orpheus, null)).toBe("orpheus");
    expect(tandemReplyEngineChoice("win32", orpheus, null)).toBe("orpheus");
  });
});

describe("tandemReplyEnginePatch", () => {
  it("keeps listening on Apple speech unless Gemini Live is picked", () => {
    expect(tandemReplyEnginePatch("kokoro")).toEqual({
      desktopControlVoiceProvider: "apple",
      tandemVoiceEngine: "kokoro",
    });
    expect(tandemReplyEnginePatch("orpheus")).toEqual({
      desktopControlVoiceProvider: "apple",
      tandemVoiceEngine: "orpheus",
    });
    expect(tandemReplyEnginePatch("gemini_live")).toEqual({
      desktopControlVoiceProvider: "gemini_live",
    });
  });
});

describe("tandemKokoroStatus", () => {
  it("says what Kokoro needs before it can speak", () => {
    expect(
      tandemSpeechModelStatus("Kokoro", { state: "downloadable", totalBytes: 226_845_969 }),
    ).toBe("Downloads 227 MB the first time it is used.");
    expect(
      tandemSpeechModelStatus("Kokoro", {
        state: "downloading",
        downloadedBytes: 113_500_000,
        totalBytes: 226_845_969,
      }),
    ).toBe("Downloading Kokoro… 50%");
    expect(tandemSpeechModelStatus("Kokoro", { state: "installed" })).toBe(
      "Kokoro runs on this machine.",
    );
    expect(
      tandemSpeechModelStatus("Kokoro", { state: "unavailable", reason: "Not on linux-riscv64." }),
    ).toBe("Not on linux-riscv64.");
  });
});

describe("tandemVoiceLabel", () => {
  it("names a voice with its accent and gender, or gender alone for Orpheus", () => {
    expect(
      tandemVoiceLabel({ id: "bm_george", name: "George", accent: "British", gender: "male" }),
    ).toBe("George · British, male");
    expect(tandemVoiceLabel({ id: "leah", name: "Leah", gender: "female" })).toBe("Leah · female");
  });
});

describe("tandemVoicePreviewInput", () => {
  it("builds preview input for apple, kokoro, and orpheus", () => {
    const settings = {
      tandemVoiceKokoroVoice: "af_heart",
      tandemVoiceOrpheusVoice: "leah",
      tandemVoiceSpeed: 1.1,
    };
    expect(tandemVoicePreviewInput("apple", settings)).toEqual({ engine: "apple" });
    expect(tandemVoicePreviewInput("kokoro", settings)).toEqual({
      engine: "kokoro",
      voice: "af_heart",
      speed: 1.1,
    });
    expect(tandemVoicePreviewInput("orpheus", settings)).toEqual({
      engine: "orpheus",
      voice: "leah",
      speed: 1.1,
    });
  });
});

it("shows a speech model download that outlived a failed request", () => {
  const model = {
    id: DEFAULT_SPEECH_MODEL_ID,
    name: "Parakeet",
    size: 1_000,
    downloaded: 400,
    state: "downloading",
  } as unknown as Parameters<typeof tandemHearingModel>[0][number];
  expect(tandemHearingModel([model], "The connection was lost.")).toMatchObject({
    status: "Downloading its speech model… 40% The connection was lost.",
    action: "cancel",
  });
});
