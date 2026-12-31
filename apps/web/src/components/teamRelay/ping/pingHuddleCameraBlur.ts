import { computePortraitMask, createPortraitMaskState } from "./pingHuddleCameraBlurCore";

const MASK_WIDTH = 96;
const MASK_HEIGHT = 54;
const BLUR_FPS = 24;

type BlurCapableTrack = MediaStreamTrack & {
  getCapabilities?: () => MediaTrackCapabilities & { backgroundBlur?: boolean[] };
  applyConstraints: (
    constraints?: MediaTrackConstraints & { backgroundBlur?: boolean },
  ) => Promise<void>;
};

/**
 * Blurs a webcam background using native hardware `backgroundBlur` when available, otherwise a
 * 24 fps face-tracked canvas matte. Stopping the returned track also stops the raw camera track.
 */
export async function applyHuddleCameraBlur(
  rawStream: MediaStream,
  onRawEnded: () => void,
): Promise<MediaStreamTrack | null> {
  const rawTrack = rawStream.getVideoTracks()[0] ?? null;
  if (!rawTrack) return null;

  // Prefer native hardware portrait blur when available (macOS Studio/Portrait, Windows Studio).
  const blurTrack = rawTrack as BlurCapableTrack;
  try {
    const caps = blurTrack.getCapabilities?.();
    if (Array.isArray(caps?.backgroundBlur) && caps.backgroundBlur.includes(true)) {
      await blurTrack.applyConstraints({ backgroundBlur: true });
      rawTrack.addEventListener("ended", onRawEnded, { once: true });
      return rawTrack;
    }
  } catch {
    // Fall back to software compositor below.
  }

  if (typeof document === "undefined") {
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }

  const video = document.createElement("video");
  video.srcObject = rawStream;
  video.muted = true;
  video.playsInline = true;
  try {
    await video.play();
  } catch {
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }

  const settings = rawTrack.getSettings();
  const width = Math.min(1280, Math.max(320, video.videoWidth || settings.width || 640));
  const height = Math.min(720, Math.max(180, video.videoHeight || settings.height || 360));

  const outputCanvas = document.createElement("canvas");
  outputCanvas.width = width;
  outputCanvas.height = height;
  const outputCtx = outputCanvas.getContext("2d");

  const fgCanvas = document.createElement("canvas");
  fgCanvas.width = width;
  fgCanvas.height = height;
  const fgCtx = fgCanvas.getContext("2d");

  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = MASK_WIDTH;
  sampleCanvas.height = MASK_HEIGHT;
  const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = MASK_WIDTH;
  maskCanvas.height = MASK_HEIGHT;
  const maskCtx = maskCanvas.getContext("2d");

  if (
    !outputCtx ||
    !fgCtx ||
    !sampleCtx ||
    !maskCtx ||
    typeof outputCanvas.captureStream !== "function"
  ) {
    video.srcObject = null;
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }

  const maskImage = maskCtx.createImageData(MASK_WIDTH, MASK_HEIGHT);
  const maskState = createPortraitMaskState();

  const outputStream = outputCanvas.captureStream(BLUR_FPS);
  const processedTrack = outputStream.getVideoTracks()[0] ?? null;
  if (!processedTrack) {
    video.srcObject = null;
    rawTrack.addEventListener("ended", onRawEnded, { once: true });
    return rawTrack;
  }

  let stopped = false;
  const drawFrame = () => {
    if (stopped || video.readyState < 2 || !processedTrack.enabled) return;
    // Resize dynamically if camera negotiates a new resolution.
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      const targetW = Math.min(1280, video.videoWidth);
      const targetH = Math.min(720, video.videoHeight);
      if (outputCanvas.width !== targetW || outputCanvas.height !== targetH) {
        outputCanvas.width = targetW;
        outputCanvas.height = targetH;
        fgCanvas.width = targetW;
        fgCanvas.height = targetH;
      }
    }
    const w = outputCanvas.width;
    const h = outputCanvas.height;

    // 1. Downsample frame and compute smooth portrait alpha matte.
    sampleCtx.drawImage(video, 0, 0, MASK_WIDTH, MASK_HEIGHT);
    const frameData = sampleCtx.getImageData(0, 0, MASK_WIDTH, MASK_HEIGHT).data;
    computePortraitMask(frameData, MASK_WIDTH, MASK_HEIGHT, maskState, maskImage.data);
    maskCtx.putImageData(maskImage, 0, 0);

    // 2. Draw blurred background slightly zoomed (1.04x) to avoid dark edge bleed.
    outputCtx.save();
    outputCtx.filter = "blur(14px)";
    const bleedX = w * 0.02;
    const bleedY = h * 0.02;
    outputCtx.drawImage(video, -bleedX, -bleedY, w + bleedX * 2, h + bleedY * 2);
    outputCtx.restore();

    // 3. Draw sharp foreground masked with feathered portrait matte.
    fgCtx.save();
    fgCtx.globalCompositeOperation = "source-over";
    fgCtx.filter = "none";
    fgCtx.clearRect(0, 0, w, h);
    fgCtx.drawImage(video, 0, 0, w, h);
    fgCtx.globalCompositeOperation = "destination-in";
    fgCtx.filter = "blur(6px)";
    fgCtx.drawImage(maskCanvas, 0, 0, w, h);
    fgCtx.restore();

    outputCtx.drawImage(fgCanvas, 0, 0, w, h);
  };

  drawFrame();
  const intervalId = window.setInterval(drawFrame, Math.round(1000 / BLUR_FPS));

  const originalStop = processedTrack.stop.bind(processedTrack);
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(intervalId);
    video.pause();
    video.srcObject = null;
    originalStop();
    for (const track of rawStream.getTracks()) track.stop();
  };

  processedTrack.stop = cleanup;
  rawTrack.addEventListener(
    "ended",
    () => {
      if (stopped) return;
      cleanup();
      onRawEnded();
    },
    { once: true },
  );
  processedTrack.addEventListener("ended", cleanup, { once: true });
  return processedTrack;
}
