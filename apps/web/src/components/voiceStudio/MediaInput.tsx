import { useEffect, useRef, useState } from "react";
import { Mic, Square, UploadCloud, FolderOpen } from "lucide-react";
import { useGT } from "gt-react";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { assetEnvironment } from "~/state/assets";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Waveform } from "./Waveform";

export function ProjectAudio({
  cwd,
  environmentId,
  onFile,
}: {
  cwd: string;
  environmentId: EnvironmentId;
  onFile: (file: File) => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [failed, setFailed] = useState(false);
  const base = useEnvironmentHttpBaseUrl(environmentId);
  const mint = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  async function read() {
    setFailed(false);
    try {
      const result = await mint({
        environmentId,
        input: { resource: { _tag: "draft-workspace-file", cwd, path, disposition: "attachment" } },
      });
      if (!base || result._tag !== "Success") return setFailed(true);
      const url = resolveAssetUrl(base, result.value.relativeUrl);
      if (!url) return setFailed(true);
      const res = await fetch(url);
      if (!res.ok) return setFailed(true);
      const blob = await res.blob();
      onFile(new File([blob], path.split("/").pop() ?? path, { type: blob.type }));
    } catch {
      setFailed(true);
    }
  }
  return (
    <>
      <div className="flex gap-2">
        <Input
          value={path}
          aria-label={gt`Workspace path`}
          placeholder={gt`Audio path in this project`}
          onChange={(e) => setPath(e.currentTarget.value)}
        />
        <Button variant="outline" disabled={!path.trim()} onClick={() => void read()}>
          <FolderOpen />
          {gt`Load`}
        </Button>
      </div>
      {failed ? <p role="alert">{gt`Could not open this file.`}</p> : null}
    </>
  );
}
export function MediaInput({
  file,
  onFile,
}: {
  file: File | undefined;
  onFile: (file?: File) => void;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const meter = useRef<HTMLMeterElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const alive = useRef(true);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release microphone ownership on dismissal or mode change.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);
  async function record() {
    if (recorder.current) {
      recorder.current.stop();
      return;
    }
    setError(false);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mic = new MediaRecorder(stream);
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const tick = window.setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        if (meter.current)
          meter.current.value =
            Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length) * 4;
      }, 100);
      const chunks: Blob[] = [];
      mic.ondataavailable = (e) => chunks.push(e.data);
      mic.onstop = () => {
        window.clearInterval(tick);
        void context.close();
        mic.stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        if (!alive.current) return;
        setRecording(false);
        onFile(
          new File(chunks, mic.mimeType.includes("mp4") ? "recording.m4a" : "recording.webm", {
            type: mic.mimeType,
          }),
        );
      };
      recorder.current = mic;
      mic.start();
      setRecording(true);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      setError(true);
    }
  }
  return (
    <div
      className="grid min-w-0 gap-3 rounded-xl border border-dashed bg-muted/25 p-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!recording) onFile(e.dataTransfer.files[0]);
      }}
    >
      {file && !recording ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{file.name}</span>
            <Button size="xs" variant="ghost" onClick={() => onFile()}>{gt`Remove`}</Button>
          </div>
          <Waveform key={file.lastModified + file.name} file={file} />
        </>
      ) : null}
      <input
        hidden
        type="file"
        ref={input}
        accept="audio/*,video/*"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {recording ? (
        <meter aria-label={gt`Microphone level`} className="w-full" ref={meter} />
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" disabled={recording} onClick={() => input.current?.click()}>
          <UploadCloud />
          {gt`Choose file`}
        </Button>
        <Button variant={recording ? "destructive" : "outline"} onClick={() => void record()}>
          {recording ? (
            <>
              <Square />
              {gt`Stop recording`}
            </>
          ) : (
            <>
              <Mic />
              {gt`Record`}
            </>
          )}
        </Button>
      </div>
      <p className="text-center text-xs text-muted-foreground">{gt`Drop audio or video here · 25 MB · 10 minutes`}</p>
      {error ? (
        <p role="alert">{gt`Microphone unavailable. Choose an audio file instead.`}</p>
      ) : null}
    </div>
  );
}
