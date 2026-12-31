/**
 * Synthesizes a warm, unmistakable incoming phone-call ringtone via Web Audio.
 * Repeats on a natural 2.8 s cadence until the caller stops it (answered, declined, silenced, or timed out).
 */

const RING_CADENCE_MS = 2_800;

/** Plays one two-chime harmonic phone ring burst on `context`. */
function playRingBurst(context: AudioContext): void {
  if (context.state !== "running") return;
  const now = context.currentTime + 0.02;

  const playChord = (startTime: number, frequencies: ReadonlyArray<number>, duration: number) => {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.11, startTime + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);
    gain.connect(context.destination);

    for (const freq of frequencies) {
      const osc = context.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, startTime);
      osc.connect(gain);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    }
  };

  // Warm two-step modern call chime (E5+B5 -> G#5+E6), echoed softly once.
  playChord(now, [659.25, 987.77], 0.34);
  playChord(now + 0.22, [830.61, 1318.51], 0.48);
  playChord(now + 0.72, [659.25, 987.77], 0.32);
  playChord(now + 0.94, [830.61, 1318.51], 0.52);
}

/**
 * Starts a repeating incoming-call ringtone. Returns a stop function that immediately ends
 * playback and cleans up the AudioContext and cadence timer.
 */
export function startHuddleRingtone(shouldPlay: () => boolean): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;

  let stopped = false;
  let context: AudioContext | null = null;
  try {
    context = new AudioContext();
  } catch {
    return () => undefined;
  }

  const activeContext = context;
  const pulse = () => {
    if (stopped || !shouldPlay()) return;
    if (activeContext.state === "suspended") {
      void activeContext
        .resume()
        .then(() => {
          if (!stopped && shouldPlay()) playRingBurst(activeContext);
        })
        .catch(() => undefined);
      return;
    }
    playRingBurst(activeContext);
  };

  pulse();
  const intervalId = window.setInterval(pulse, RING_CADENCE_MS);

  return () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(intervalId);
    void activeContext.close().catch(() => undefined);
  };
}
