import workletUrl from "./pingHuddleNoiseWorklet.ts?worker&url";

/**
 * Enhances a raw microphone stream with high-pass/low-pass voice conditioning and our AudioWorklet
 * spectral noise suppressor + adaptive voice gate. Stopping the returned track tears down the
 * AudioContext and stops the underlying raw microphone track so OS mic indicators turn off cleanly.
 * Falls back to the raw track if Web Audio / AudioWorklet is unavailable.
 */
export async function applyHuddleNoiseReduction(
  rawStream: MediaStream,
  onRawEnded: () => void,
): Promise<MediaStreamTrack | null> {
  const rawTrack = rawStream.getAudioTracks()[0] ?? null;
  if (!rawTrack) return null;
  try {
    rawTrack.contentHint = "speech";
  } catch {
    // Some engines treat contentHint as read-only or ignore it.
  }

  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") {
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }

  let context: AudioContext | null = null;
  try {
    context = new AudioContext({ latencyHint: "interactive" });
    if (context.state === "suspended") {
      await context.resume().catch(() => undefined);
    }
    await context.audioWorklet.addModule(workletUrl);
    if (rawTrack.readyState === "ended") {
      void context.close();
      return null;
    }

    const source = context.createMediaStreamSource(rawStream);
    // Remove HVAC/AC hum (50/60 Hz), desk thumps, and mic handling rumble below human speech.
    const highpass = context.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 85;
    highpass.Q.value = Math.SQRT1_2;

    // Trim ultrasonic hiss and coil whine above the vocal clarity band.
    const lowpass = context.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 7_500;
    lowpass.Q.value = Math.SQRT1_2;

    const denoiser = new AudioWorkletNode(context, "t3-huddle-noise-reducer", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const destination = context.createMediaStreamDestination();

    source.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(denoiser);
    denoiser.connect(destination);

    const processedTrack = destination.stream.getAudioTracks()[0] ?? null;
    if (!processedTrack) {
      void context.close();
      rawTrack.addEventListener("ended", onRawEnded, { once: true });
      return rawTrack;
    }
    try {
      processedTrack.contentHint = "speech";
    } catch {
      // Ignored where unsupported.
    }

    let cleanedUp = false;
    const activeContext = context;
    const originalStop = processedTrack.stop.bind(processedTrack);
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      source.disconnect();
      highpass.disconnect();
      lowpass.disconnect();
      denoiser.disconnect();
      originalStop();
      for (const track of rawStream.getTracks()) track.stop();
      void activeContext.close().catch(() => undefined);
    };

    processedTrack.stop = cleanup;
    rawTrack.addEventListener(
      "ended",
      () => {
        if (cleanedUp) return;
        cleanup();
        onRawEnded();
      },
      { once: true },
    );
    processedTrack.addEventListener("ended", cleanup, { once: true });
    return processedTrack;
  } catch {
    void context?.close().catch(() => undefined);
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }
}
