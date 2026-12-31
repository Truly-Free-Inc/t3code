import { describe, expect, it, vi } from "vite-plus/test";

import {
  computeContainedVideoRect,
  LASER_TTL_MS,
  parseAnnotationMessage,
  pruneExpiredLaserStrokes,
  startAnnotationStroke,
  useHuddleAnnotations,
} from "./pingHuddleAnnotations";
import { computePortraitMask, createPortraitMaskState } from "./pingHuddleCameraBlurCore";
import { HuddleNoiseReducer } from "./pingHuddleNoiseCore";
import {
  computeRmsLevel,
  evaluateSpeakingSessions,
  SPEAKING_HOLD_MS,
  SPEAKING_ONSET_THRESHOLD,
  type SpeakingTrackerEntry,
} from "./pingHuddleSpeaking";

function rms(samples: Float32Array, start = 0): number {
  let sum = 0;
  let count = 0;
  for (let i = start; i < samples.length; i += 1) {
    sum += samples[i]! * samples[i]!;
    count += 1;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

describe("HuddleNoiseReducer", () => {
  it("strongly attenuates stationary broadband noise while preserving speech-band signal", () => {
    const sampleRate = 48_000;
    const reducer = new HuddleNoiseReducer({ sampleRate });
    // Deterministic PRNG for repeatable broadband fan/room hiss.
    let seed = 0x12345678;
    const nextNoise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    // 1. Feed 0.4 s of stationary broadband noise (amplitude 0.04) so the noise floor converges.
    const noiseLen = Math.floor(sampleRate * 0.4);
    const noiseIn = new Float32Array(noiseLen);
    const noiseOut = new Float32Array(noiseLen);
    for (let i = 0; i < noiseLen; i += 1) noiseIn[i] = nextNoise() * 0.04;
    reducer.processBlock(noiseIn, noiseOut);

    const inputNoiseRms = rms(noiseIn, Math.floor(noiseLen / 2));
    const outputNoiseRms = rms(noiseOut, Math.floor(noiseLen / 2));
    const attenuationDb = 20 * Math.log10(inputNoiseRms / Math.max(outputNoiseRms, 1e-9));
    // Must achieve >15 dB reduction on stationary background noise.
    expect(attenuationDb).toBeGreaterThan(15);

    // 2. Feed speech-band harmonic signal (440 Hz + 880 Hz) over the same noise floor.
    const speechLen = Math.floor(sampleRate * 0.25);
    const speechIn = new Float32Array(speechLen);
    const speechOut = new Float32Array(speechLen);
    for (let i = 0; i < speechLen; i += 1) {
      const t = i / sampleRate;
      speechIn[i] =
        0.35 * Math.sin(2 * Math.PI * 440 * t) +
        0.18 * Math.sin(2 * Math.PI * 880 * t) +
        nextNoise() * 0.02;
    }
    reducer.processBlock(speechIn, speechOut);

    const outputSpeechRms = rms(speechOut, Math.floor(speechLen / 2));
    expect(outputSpeechRms).toBeGreaterThan(0.15);
    // Output must remain finite and strictly clamped to [-1, 1].
    for (let i = 0; i < speechOut.length; i += 1) {
      expect(Number.isFinite(speechOut[i])).toBe(true);
      expect(Math.abs(speechOut[i]!)).toBeLessThanOrEqual(1);
    }
  });
});

describe("huddle speaking detection", () => {
  it("applies onset threshold and hold hysteresis so indicators do not flicker between syllables", () => {
    const tracker = new Map<string, SpeakingTrackerEntry>();
    const silent = computeRmsLevel(new Float32Array(256));
    expect(silent).toBe(0);

    // Below onset -> not speaking.
    expect([
      ...evaluateSpeakingSessions(tracker, new Map([["s1", SPEAKING_ONSET_THRESHOLD * 0.5]]), 100),
    ]).toEqual([]);

    // Above onset -> speaking immediately.
    expect([
      ...evaluateSpeakingSessions(tracker, new Map([["s1", SPEAKING_ONSET_THRESHOLD * 2]]), 200),
    ]).toEqual(["s1"]);

    // Brief syllable pause shorter than hold -> stays speaking.
    expect([
      ...evaluateSpeakingSessions(tracker, new Map([["s1", 0.001]]), 200 + SPEAKING_HOLD_MS - 50),
    ]).toEqual(["s1"]);

    // Silence past hold duration -> clears cleanly.
    expect([
      ...evaluateSpeakingSessions(tracker, new Map([["s1", 0.001]]), 200 + SPEAKING_HOLD_MS + 10),
    ]).toEqual([]);
  });
});

describe("portrait camera blur mask", () => {
  it("tracks a person in frame and masks background corners to zero alpha", () => {
    const width = 96;
    const height = 54;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const out = new Uint8ClampedArray(width * height * 4);
    const state = createPortraitMaskState();

    // Paint uniform cool blue wall background, with a warm skin-tone face & dark shirt shifted right.
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const dx = (x / width - 0.62) / 0.1;
        const dy = (y / height - 0.36) / 0.15;
        if (dx * dx + dy * dy <= 1) {
          // Skin tone
          rgba[idx] = 215;
          rgba[idx + 1] = 165;
          rgba[idx + 2] = 135;
        } else if (y / height > 0.52 && Math.abs(x / width - 0.62) < 0.2) {
          // Dark shirt / torso
          rgba[idx] = 35;
          rgba[idx + 1] = 45;
          rgba[idx + 2] = 55;
        } else {
          // Light cool wall
          rgba[idx] = 225;
          rgba[idx + 1] = 232;
          rgba[idx + 2] = 240;
        }
        rgba[idx + 3] = 255;
      }
    }

    // Converge over several frames.
    for (let frame = 0; frame < 15; frame += 1) {
      computePortraitMask(rgba, width, height, state, out);
    }

    // Face tracker moved toward x=0.62.
    expect(state.faceX).toBeGreaterThan(0.56);
    // Top-left wall corner is fully masked as background (alpha 0).
    expect(out[3]).toBe(0);
    // Face center pixel is solid foreground (alpha > 200).
    const faceIdx = (Math.round(0.36 * height) * width + Math.round(0.62 * width)) * 4 + 3;
    expect(out[faceIdx]).toBeGreaterThan(200);
  });
});

describe("screen annotation helpers", () => {
  it("computes letterboxed contained video rect accurately", () => {
    // 16:9 video inside a 4:3 container -> letterboxed top & bottom.
    const rect = computeContainedVideoRect(800, 600, 1920, 1080);
    expect(rect.x).toBe(0);
    expect(rect.width).toBe(800);
    expect(rect.height).toBeCloseTo(450, 2);
    expect(rect.y).toBeCloseTo(75, 2);

    // Portrait video inside landscape container -> pillarboxed left & right.
    const pillar = computeContainedVideoRect(1000, 500, 500, 1000);
    expect(pillar.y).toBe(0);
    expect(pillar.height).toBe(500);
    expect(pillar.width).toBeCloseTo(250, 2);
    expect(pillar.x).toBeCloseTo(375, 2);
  });

  it("validates wire messages and prunes expired laser strokes", () => {
    expect(parseAnnotationMessage("not json")).toBeNull();
    expect(parseAnnotationMessage(JSON.stringify({ _tag: "unknown" }))).toBeNull();

    const parsed = parseAnnotationMessage(
      JSON.stringify({
        _tag: "annotation-stroke",
        stroke: {
          id: "s1",
          screenSessionId: "peer-1",
          tool: "arrow",
          color: "#ef4444",
          points: [-0.2, 0.5, 1.5, 0.8],
        },
      }),
    );
    expect(parsed).toEqual({
      _tag: "annotation-stroke",
      stroke: {
        id: "s1",
        screenSessionId: "peer-1",
        tool: "arrow",
        color: "#ef4444",
        points: [0, 0.5, 1, 0.8],
      },
    });

    vi.useFakeTimers();
    try {
      const epoch = 1_700_000_000_000;
      vi.setSystemTime(epoch);
      useHuddleAnnotations.setState({ byScreen: {} });
      startAnnotationStroke({
        screenSessionId: "peer-1",
        authorPubkey: "a".repeat(64),
        authorSessionId: "me",
        tool: "laser",
        color: "#ef4444",
        x: 0.3,
        y: 0.4,
      });
      expect(useHuddleAnnotations.getState().byScreen["peer-1"]?.length).toBe(1);
      pruneExpiredLaserStrokes(epoch + LASER_TTL_MS + 100);
      expect(useHuddleAnnotations.getState().byScreen["peer-1"]?.length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
