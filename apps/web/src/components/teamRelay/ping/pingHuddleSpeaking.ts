import type { HuddleCallState } from "@t3tools/client-runtime/state/ping-huddle-call";
import { useEffect } from "react";
import { create } from "zustand";

const SAMPLE_INTERVAL_MS = 80;
const ANALYSER_FFT_SIZE = 256;
/** RMS level (~ -34 dBFS) that marks a participant as actively speaking. */
export const SPEAKING_ONSET_THRESHOLD = 0.02;
/** Lower release threshold to avoid chattering around the onset boundary. */
const SPEAKING_RELEASE_THRESHOLD = 0.012;
/** Keep the indicator lit briefly between syllables so it feels smooth, not flickery. */
export const SPEAKING_HOLD_MS = 350;

export interface SpeakingTrackerEntry {
  speaking: boolean;
  lastSpokeAt: number;
}

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * Updates per-session speaking hysteresis state in place and returns the set of currently
 * speaking sessionIds.
 */
export function evaluateSpeakingSessions(
  tracker: Map<string, SpeakingTrackerEntry>,
  levels: ReadonlyMap<string, number>,
  nowMs: number,
): ReadonlySet<string> {
  for (const sessionId of tracker.keys()) {
    if (!levels.has(sessionId)) tracker.delete(sessionId);
  }
  const active = new Set<string>();
  for (const [sessionId, rms] of levels) {
    let entry = tracker.get(sessionId);
    if (!entry) {
      entry = { speaking: false, lastSpokeAt: -Infinity };
      tracker.set(sessionId, entry);
    }
    if (rms >= SPEAKING_ONSET_THRESHOLD) {
      entry.speaking = true;
      entry.lastSpokeAt = nowMs;
    } else if (entry.speaking) {
      if (rms >= SPEAKING_RELEASE_THRESHOLD) {
        entry.lastSpokeAt = nowMs;
      } else if (nowMs - entry.lastSpokeAt >= SPEAKING_HOLD_MS) {
        entry.speaking = false;
      }
    }
    if (entry.speaking) active.add(sessionId);
  }
  return active;
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export const useHuddleSpeaking = create<{
  readonly speaking: ReadonlySet<string>;
}>(() => ({ speaking: EMPTY_SET }));

export function useIsHuddleSessionSpeaking(sessionId: string): boolean {
  return useHuddleSpeaking((state) => state.speaking.has(sessionId));
}

interface MeterNode {
  readonly track: MediaStreamTrack;
  readonly source: MediaStreamAudioSourceNode;
  readonly analyser: AnalyserNode;
}

/**
 * Measures live voice activity for local and connected remote audio tracks on one shared
 * AudioContext. Publishes to `useHuddleSpeaking` only when the set of active speakers changes.
 */
export function HuddleAudioMonitor({ call }: { readonly call: HuddleCallState }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches passive Web Audio AnalyserNodes to live MediaStreamTracks for speaking indicators
  useEffect(() => {
    if (typeof AudioContext === "undefined") return;
    let context: AudioContext | null = null;
    try {
      context = new AudioContext();
    } catch {
      return;
    }
    const activeContext = context;
    const meters = new Map<string, MeterNode>();
    const tracker = new Map<string, SpeakingTrackerEntry>();
    const samples = new Float32Array(ANALYSER_FFT_SIZE);

    const dropMeter = (sessionId: string) => {
      const meter = meters.get(sessionId);
      if (!meter) return;
      meter.source.disconnect();
      meter.analyser.disconnect();
      meters.delete(sessionId);
    };

    const ensureMeter = (sessionId: string, track: MediaStreamTrack) => {
      const existing = meters.get(sessionId);
      if (existing?.track === track) return existing;
      dropMeter(sessionId);
      try {
        const source = activeContext.createMediaStreamSource(new MediaStream([track]));
        const analyser = activeContext.createAnalyser();
        analyser.fftSize = ANALYSER_FFT_SIZE;
        analyser.smoothingTimeConstant = 0.25;
        source.connect(analyser);
        const created: MeterNode = { track, source, analyser };
        meters.set(sessionId, created);
        return created;
      } catch {
        return null;
      }
    };

    const syncTracks = () => {
      const liveTracks = new Map<string, MediaStreamTrack>();
      if (call.media.audio && call.local.audio) {
        const localTrack = call.local.audio as unknown as MediaStreamTrack;
        if (localTrack.readyState === "live" && localTrack.enabled) {
          liveTracks.set(call.sessionId, localTrack);
        }
      }
      for (const peer of call.peers) {
        if (peer.status !== "connected" || !peer.tracks.audio) continue;
        const participant = call.participants.find((one) => one.sessionId === peer.sessionId);
        if (participant && !participant.media.audio) continue;
        const remoteTrack = peer.tracks.audio as unknown as MediaStreamTrack;
        if (remoteTrack.readyState === "live") {
          liveTracks.set(peer.sessionId, remoteTrack);
        }
      }
      for (const sessionId of meters.keys()) {
        if (!liveTracks.has(sessionId)) dropMeter(sessionId);
      }
      for (const [sessionId, track] of liveTracks) {
        ensureMeter(sessionId, track);
      }
    };

    syncTracks();
    const timer = window.setInterval(() => {
      if (activeContext.state === "suspended") {
        void activeContext.resume().catch(() => undefined);
      }
      const levels = new Map<string, number>();
      for (const [sessionId, meter] of meters) {
        if (meter.track.readyState !== "live" || !meter.track.enabled) {
          levels.set(sessionId, 0);
          continue;
        }
        meter.analyser.getFloatTimeDomainData(samples);
        levels.set(sessionId, computeRmsLevel(samples));
      }
      const next = evaluateSpeakingSessions(tracker, levels, performance.now());
      if (!setsEqual(useHuddleSpeaking.getState().speaking, next)) {
        useHuddleSpeaking.setState({ speaking: next });
      }
    }, SAMPLE_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      for (const sessionId of meters.keys()) dropMeter(sessionId);
      void activeContext.close().catch(() => undefined);
      if (useHuddleSpeaking.getState().speaking.size > 0) {
        useHuddleSpeaking.setState({ speaking: EMPTY_SET });
      }
    };
  }, [call]);

  return null;
}
