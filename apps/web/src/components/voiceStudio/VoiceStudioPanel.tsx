import { useVoiceScripts } from "./script";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import {
  isActiveVoiceJob,
  presetName,
  voiceSession,
} from "@t3tools/client-runtime/state/voice-studio";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VoiceJob, VoicePreset } from "@t3tools/contracts/voiceStudio";
import { useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useComposerDraftStore, useComposerThreadDraft } from "~/composerDraftStore";
import { randomUUID } from "~/lib/randomUUID";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";

type Props = { environmentId: EnvironmentId; threadRef?: ScopedThreadRef };
export function VoiceStudioPanel(props: Props) {
  const allowed = useAtomValue(serverEnvironment.voiceStudio.permissionAtom(props.environmentId));
  const base = useEnvironmentHttpBaseUrl(props.environmentId);
  const gt = useGT();
  return allowed && base ? (
    <Connected key={base} {...props} base={base} />
  ) : (
    <p className="p-4 text-muted-foreground text-sm">{gt`Reconnect to an approved environment.`}</p>
  );
}

function Connected({ environmentId, threadRef, base }: Props & { base: string }) {
  const gt = useGT();
  const command = useAtomCommand(serverEnvironment.voiceStudio, { reportFailure: false });
  const [studio] = useState(() =>
    voiceSession(
      async (input) => {
        const result = await command({ environmentId, input });
        if (result._tag !== "Success") throw new Error(atomCommandFailureMessage(result));
        return result.value;
      },
      () => base,
      threadRef?.threadId,
    ),
  );
  const { status, busy, jobs, error, brief, edited } = useSyncExternalStore(
    studio.subscribe,
    studio.snapshot,
  );
  const draft = edited ?? brief;
  const [override, setOverride] = useState<VoicePreset>();
  const voice = override ?? status?.voice;
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <strong>{gt`Voice Studio`}</strong>
          <p className="text-muted-foreground text-xs">{gt`mini-2 via TruSphere`}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !!edited}
          onClick={() => void studio.run({ op: "status" })}
        >
          {busy ? gt`Updating…` : gt`Refresh`}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {status ? (
        <>
          <fieldset className="space-y-2">
            <legend className="font-medium">
              {threadRef ? gt`Voice for this take` : gt`Default voice`}
            </legend>
            <div className="flex flex-wrap gap-2">
              {status.voices.map((v) => (
                <Button
                  key={v}
                  aria-pressed={voice === v}
                  variant={voice === v ? "default" : "outline"}
                  disabled={busy || !!edited}
                  onClick={() =>
                    threadRef
                      ? setOverride(v)
                      : void studio.run({ op: "preferences", version: status.version, voice: v })
                  }
                >
                  {presetName(v)}
                </Button>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">{gt`Kokoro · English · Whisper transcription`}</p>
          </fieldset>
          {threadRef && voice ? (
            <Workspace
              threadRef={threadRef}
              studio={studio}
              jobs={jobs}
              voice={voice}
              busy={busy}
            />
          ) : (
            <>
              <label className="flex items-center justify-between gap-4">
                {gt`Use this voice for Tandem replies`}
                <Switch
                  checked={status.tandem}
                  disabled={busy || (!status.live && !status.tandem)}
                  onCheckedChange={(enabled) => void studio.run({ op: "tandem", enabled })}
                />
              </label>
              <p className="text-muted-foreground">
                {status.live
                  ? gt`Tandem sends reply text to mini-2 through TruSphere. Audio is never saved. Automatic replies and Gemini Live stay unchanged.`
                  : gt`Live speech has not been approved for this release.`}
              </p>
              {draft && draft.voice === status.voice ? (
                <fieldset className="grid gap-3 border-t pt-3" disabled={busy}>
                  <label className="grid gap-1.5">
                    <strong>{gt`Voice description`}</strong>
                    <Textarea
                      className="min-h-28"
                      maxLength={16384}
                      value={draft.description}
                      placeholder={gt`Warm, grounded, conversational. Crisp diction and an unhurried pace.`}
                      onChange={(event) =>
                        studio.editBrief("description", event.currentTarget.value)
                      }
                    />
                  </label>
                  <label className="grid gap-1.5">
                    {gt`Language`}
                    <Textarea
                      rows={1}
                      maxLength={256}
                      value={draft.language}
                      placeholder={gt`English`}
                      onChange={(event) => studio.editBrief("language", event.currentTarget.value)}
                    />
                  </label>
                  <label className="grid gap-1.5">
                    {gt`Accent`}
                    <Textarea
                      rows={1}
                      maxLength={1024}
                      value={draft.accent}
                      placeholder={gt`General American`}
                      onChange={(event) => studio.editBrief("accent", event.currentTarget.value)}
                    />
                  </label>
                  <p className="text-muted-foreground text-xs">{gt`Private notes for future voice design. Saving them leaves preset speech and Tandem unchanged. Clear all fields and save to erase them.`}</p>
                  <Button
                    disabled={!edited || busy}
                    onClick={() => void studio.run({ ...draft, op: "saveBrief" })}
                  >{gt`Save description`}</Button>
                </fieldset>
              ) : null}
              <p className="text-muted-foreground text-xs">
                {gt`Release`} {status.release.slice(0, 12)}
              </p>
            </>
          )}
        </>
      ) : error && !threadRef ? (
        <Button
          variant="outline"
          onClick={() => void studio.run({ op: "tandem", enabled: false })}
        >{gt`Disconnect Tandem`}</Button>
      ) : null}
    </div>
  );
}

function Workspace({
  studio,
  threadRef,
  voice,
  jobs,
  busy,
}: {
  studio: ReturnType<typeof voiceSession>;
  threadRef: ScopedThreadRef;
  voice: VoicePreset;
  jobs: readonly VoiceJob[];
  busy: boolean;
}) {
  const gt = useGT();
  const thread = threadRef.threadId;
  const scriptKey = scopedThreadKey(threadRef);
  const text = useVoiceScripts((state) => state[scriptKey] ?? "");
  const setText = (value: string) => useVoiceScripts.setState({ [scriptKey]: value });
  const [source, setSource] = useState<Blob>();
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<{ job: VoiceJob; file?: File; transcript?: string }>();
  const recorder = useRef<MediaRecorder | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the microphone when the thread panel closes.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      recorder.current?.stream.getTracks().forEach((track) => track.stop());
    };
  }, []);
  async function capture() {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const mic = new MediaRecorder(stream);
      recorder.current = mic;
      mic.ondataavailable = (event) => {
        if (mounted.current) setSource(event.data);
      };
      mic.onstop = () => {
        mic.stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
      };
      mic.start();
      setRecording(true);
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      setNotice(gt`Microphone unavailable. Choose an audio file instead.`);
    }
  }
  async function transfer(task: () => Promise<void>) {
    setLoading(true);
    setNotice("");
    try {
      await task();
    } catch {
      setNotice(gt`Audio transfer failed. Check the connection and try again.`);
    }
    setLoading(false);
  }
  const result = selected && jobs.some((job) => job.id === selected.job.id) ? selected : null;
  return (
    <>
      <div className="grid gap-2">
        <label htmlFor="voice-script">{gt`Speak`}</label>
        <Textarea
          id="voice-script"
          className="min-h-32"
          placeholder={gt`Enter a script or paste a reply`}
          value={text}
          maxLength={2000}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        <p className="text-xs text-muted-foreground">{text.length} / 2000</p>
        <Button
          disabled={busy || loading || !text.trim() || text.length > 2000}
          onClick={() =>
            void studio.run({ op: "generate", text, voice, thread, key: randomUUID() })
          }
        >{gt`Generate speech`}</Button>
      </div>
      <div className="grid gap-2 border-t pt-3">
        <strong>{gt`Transcribe`}</strong>
        <p className="text-muted-foreground text-xs">{gt`WAV, M4A or WebM · up to 25 MB and 10 minutes`}</p>
        <input
          type="file"
          aria-label={gt`Choose audio`}
          accept=".wav,.m4a,.webm"
          disabled={recording || loading}
          onChange={(event) => setSource(event.target.files?.[0])}
        />
        <Button variant="outline" disabled={loading} onClick={() => void capture()}>
          {recording ? gt`Stop recording` : gt`Record`}
        </Button>
        {source && !recording ? (
          <>
            <Audio blob={source} />
            <div className="flex gap-2">
              <Button
                disabled={busy || loading || source.size > 25 * 1024 * 1024}
                onClick={() =>
                  void transfer(async () => {
                    await studio.upload(randomUUID(), await source.arrayBuffer());
                    setSource(undefined);
                  })
                }
              >{gt`Transcribe`}</Button>
              <Button variant="ghost" onClick={() => setSource(undefined)}>{gt`Discard`}</Button>
            </div>
          </>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{gt`Selected text and audio go to mini-2 via TruSphere. Private results expire after 7 days. Copies added to a thread follow its retention.`}</p>
      {notice ? <p role="alert">{notice}</p> : null}
      <h3 className="border-t pt-3 font-medium">{gt`Jobs & history`}</h3>
      {jobs.length === 0 ? (
        <p className="text-muted-foreground">{gt`No jobs in this thread yet.`}</p>
      ) : null}
      {jobs.map((job) => (
        <div key={job.id} className="grid gap-2 border-b pb-3">
          <div>
            {job.voice ? presetName(job.voice) : gt`Transcript`} · {job.state}
          </div>
          <p className="text-muted-foreground text-xs">
            {new Date(job.created * 1000).toLocaleString()} · {gt`Expires`}{" "}
            {new Date(job.expires * 1000).toLocaleDateString()}
          </p>
          <div className="flex gap-2">
            {job.state === "succeeded" ? (
              <Button
                variant="outline"
                disabled={loading}
                onClick={() =>
                  void transfer(async () => {
                    const data = await studio.download(job);
                    setSelected(
                      job.kind === "generate"
                        ? { job, file: new File([data], job.id + ".wav", { type: "audio/wav" }) }
                        : { job, transcript: new TextDecoder().decode(data) },
                    );
                  })
                }
              >{gt`Review`}</Button>
            ) : null}
            <Button
              variant="ghost"
              disabled={busy || loading}
              onClick={() => {
                const active = isActiveVoiceJob(job);
                if (active || window.confirm(gt`Delete this private result?`))
                  void studio.run({ op: active ? "cancel" : "delete", thread, id: job.id });
              }}
            >
              {isActiveVoiceJob(job) ? gt`Cancel` : gt`Delete`}
            </Button>
          </div>
          {result?.job.id === job.id ? (
            <Review key={job.id} result={result} threadRef={threadRef} />
          ) : null}
        </div>
      ))}
    </>
  );
}

function Audio({ blob }: { blob: Blob }) {
  const audio = useRef<HTMLAudioElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The player owns this URL for the lifetime of the selected take.
  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    const url = URL.createObjectURL(blob);
    player.src = url;
    return () => {
      player.pause();
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return <audio controls ref={audio} className="w-full" />;
}
function Review({
  result,
  threadRef,
}: {
  result: { job: VoiceJob; file?: File; transcript?: string };
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const draft = useComposerThreadDraft(threadRef);
  const [text, setText] = useState(result.transcript ?? "");
  const [added, setAdded] = useState(false);
  const { file, job } = result;
  return (
    <>
      {file ? (
        <Audio blob={file} />
      ) : (
        <Textarea
          value={text}
          aria-label={gt`Transcript`}
          onChange={(event) => setText(event.currentTarget.value)}
        />
      )}
      <Button
        disabled={added || (!file && !text.trim())}
        onClick={() => {
          const store = useComposerDraftStore.getState();
          if (file) {
            const addedFile = store.addFiles(threadRef, [
              {
                type: "file",
                id: job.id,
                name: file.name,
                mimeType: file.type,
                sizeBytes: file.size,
                file,
              },
            ]);
            if (!addedFile.committedIds.length) return;
          } else store.setPrompt(threadRef, [draft.prompt, text].filter(Boolean).join("\n"));
          setAdded(true);
        }}
      >
        {added ? gt`Added to draft` : gt`Add to draft`}
      </Button>
    </>
  );
}
