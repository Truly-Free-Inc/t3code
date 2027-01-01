import { observeResize } from "~/lib/observeResize";
import { voiceTime } from "@t3tools/client-runtime/state/voice-studio";
import { useGT } from "gt-react";
import { Play, Pause, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";

function draw(canvas: HTMLCanvasElement, samples: Float32Array) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const bars = Math.max(1, Math.floor(canvas.clientWidth / 4));
  const height = 100;
  canvas.width = bars * 8;
  canvas.height = height;
  ctx.fillStyle = getComputedStyle(canvas).color;
  for (let i = 0; i < bars; i++) {
    let peak = 0;
    const end = Math.floor(((i + 1) * samples.length) / bars);
    for (let j = Math.floor((i * samples.length) / bars); j < end; j++)
      peak = Math.max(peak, Math.abs(samples[j]!));
    const h = Math.max(3, Math.sqrt(peak) * height);
    ctx.beginPath();
    ctx.roundRect(i * 8, (height - h) / 2, 5, h, 2.5);
    ctx.fill();
  }
}
export function Waveform({
  file,
  autoPlay = false,
  solo,
  onSolo,
  dimmed,
}: {
  file: Blob;
  autoPlay?: boolean;
  solo?: boolean;
  onSolo?: () => void;
  dimmed?: boolean;
}) {
  const gt = useGT();
  const audio = useRef<HTMLAudioElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Decode once per browser media resource and release it with the player.
  useEffect(() => {
    const player = audio.current,
      canvas = wave.current;
    if (!player || !canvas) return;
    const url = URL.createObjectURL(file);
    player.src = url;
    if (autoPlay) void player.play().catch(() => {});
    let closed = false;
    const context = new OfflineAudioContext(1, 1, 24000);
    let stop: (() => void) | undefined;
    void file
      .arrayBuffer()
      .then((data) => context.decodeAudioData(data))
      .then((buffer) => {
        if (closed) return;
        const samples = buffer.getChannelData(0);
        stop = observeResize(canvas, () => draw(canvas, samples));
        setDuration(buffer.duration);
      })
      .catch(() => {
        if (!closed) setFailed(true);
      });
    return () => {
      closed = true;
      stop?.();
      player.pause();
      URL.revokeObjectURL(url);
    };
  }, [file, autoPlay]);
  return (
    <div className="grid gap-1.5">
      <audio
        ref={audio}
        muted={muted || dimmed}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <div className="flex items-center gap-3">
        <Button
          size="icon"
          variant="outline"
          aria-label={playing ? gt`Pause` : gt`Play`}
          onClick={() => {
            const a = audio.current;
            if (!a) return;
            if (a.paused) void a.play().catch(() => setFailed(true));
            else a.pause();
          }}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <div className="relative min-w-0 flex-1 rounded-md bg-primary/5 focus-within:ring-inset focus-within:ring-2 focus-within:ring-ring">
          <canvas className="h-14 w-full text-primary" aria-hidden ref={wave} />
          <div
            className="pointer-events-none absolute inset-y-0 left-0 border-r-2 border-primary bg-primary/15"
            style={{ width: (duration ? (100 * time) / duration : 0) + "%" }}
          />
          <input
            type="range"
            aria-label={gt`Seek`}
            min={0}
            max={duration}
            step={0.01}
            value={time}
            className="absolute inset-0 h-full w-full cursor-crosshair opacity-0"
            onChange={(e) => {
              if (audio.current) audio.current.currentTime = e.currentTarget.valueAsNumber;
              setTime(e.currentTarget.valueAsNumber);
            }}
          />
        </div>
      </div>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span className="me-auto font-mono tabular-nums">
          {voiceTime(time)} / {voiceTime(duration)}
        </span>
        {onSolo ? (
          <Button
            size="xs"
            variant={solo ? "default" : "ghost"}
            aria-pressed={solo}
            onClick={onSolo}
          >{gt`Solo`}</Button>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          aria-label={gt`Mute`}
          aria-pressed={muted}
          onClick={() => setMuted(!muted)}
        >
          {muted || dimmed ? <VolumeX /> : <Volume2 />}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={gt`Playback speed`}
          onClick={() => {
            const next = rate >= 2 ? 0.75 : rate + 0.25;
            setRate(next);
            if (audio.current) audio.current.playbackRate = next;
          }}
        >
          {rate}×
        </Button>
      </div>
      {failed ? <span role="alert">{gt`Unable to preview this recording.`}</span> : null}
    </div>
  );
}
