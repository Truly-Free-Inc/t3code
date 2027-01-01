import { useVoiceScripts } from "./script";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import {
  engineName,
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
  return <VoiceStudioView studio={studio} threadRef={threadRef} />;
}

export function VoiceStudioView({
  studio,
  threadRef,
}: {
  studio: ReturnType<typeof voiceSession>;
  threadRef: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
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
                  aria-pressed={!studio.choice() && voice === v}
                  variant={!studio.choice() && voice === v ? "default" : "outline"}
                  disabled={busy || !!edited}
                  onClick={() => {
                    if (threadRef) {
                      studio.choose(null);
                      setOverride(v);
                    } else
                      void studio.run({ op: "preferences", version: status.version, voice: v });
                  }}
                >
                  {presetName(v)}
                </Button>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">{gt`Kokoro · English · Whisper transcription`}</p>
          </fieldset>
          {status.profiles?.length ? (
            <div className="grid gap-2 border-t pt-3">
              <strong>{gt`Reference voices`}</strong>
              {status.profiles.map((profile) => (
                <div className="grid gap-1" key={profile.id}>
                  <Button
                    variant={studio.choice() === profile.id ? "default" : "outline"}
                    disabled={busy || !!edited}
                    onClick={() =>
                      threadRef
                        ? studio.choose(profile.id)
                        : void studio.run({
                            op: "selectProfile",
                            id: profile.id,
                            version: status.version,
                          })
                    }
                  >
                    <span className="truncate">{profile.name}</span> · {engineName(profile.engine)}
                  </Button>
                  <div className="flex gap-1 flex-wrap">
                    {threadRef && status.designEngines?.length ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void studio.run({ op: "inspectProfile", id: profile.id })}
                      >{gt`Refine`}</Button>
                    ) : null}
                    {profile.live && threadRef ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          status.selected === profile.id && status.tandem
                            ? void studio.run({ op: "tandem", enabled: false })
                            : void studio.enableTandem(profile.id)
                        }
                      >
                        {status.selected === profile.id && status.tandem
                          ? gt`Disconnect Tandem`
                          : gt`Use in Tandem`}
                      </Button>
                    ) : null}
                    {!threadRef ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(gt`Delete this reference and cancel its pending clones?`)
                          )
                            void studio.run({ op: "revoke", id: profile.id });
                        }}
                      >{gt`Delete reference`}</Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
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
              {!status.selected && draft && draft.voice === status.voice ? (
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
                  <p className="text-muted-foreground text-xs">{gt`Design starts from these private notes. Saving them leaves preset speech and Tandem unchanged. Clear all fields and save to erase them.`}</p>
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
  const { form, attachments, status } = studio.snapshot();
  const designing = form.mode === "design";
  const cloning = form.mode === "clone";
  const rights = () =>
    window.confirm(
      gt`I have permission to reuse this voice. Keep the encrypted reference until I delete it?`,
    );
  const canLock = !busy && !loading && !!form.name.trim() && !!studio.cloneEngine();

  const result = selected && jobs.some((job) => job.id === selected.job.id) ? selected : null;
  return (
    <>
      <div className="grid gap-2">
        {status?.designEngines?.length || status?.cloneEngines?.length ? (
          <div className="flex flex-wrap gap-2 border-t pt-3">
            <Button
              variant={form.mode === "speak" ? "default" : "outline"}
              disabled={busy || recording || loading}
              onClick={() => void studio.mode("speak")}
            >{gt`Speak`}</Button>
            {status.designEngines?.length ? (
              <Button
                variant={designing ? "default" : "outline"}
                disabled={busy || recording || loading}
                onClick={() => void studio.mode("design")}
              >{gt`Design`}</Button>
            ) : null}
            {status.cloneEngines?.length ? (
              <Button
                variant={cloning ? "default" : "outline"}
                disabled={busy || recording || loading}
                onClick={() => void studio.mode("clone")}
              >{gt`Clone`}</Button>
            ) : null}
          </div>
        ) : null}
        {designing || cloning ? (
          <>
            {designing ? (
              <>
                <strong>{gt`Design engine`}</strong>
                <div className="flex gap-2 flex-wrap">
                  {status?.designEngines?.map((engine) => (
                    <Button
                      key={engine}
                      size="sm"
                      variant={engine === studio.engine() ? "default" : "outline"}
                      onClick={() => studio.configure({ engine })}
                    >
                      {engineName(engine)}
                    </Button>
                  ))}
                </div>
              </>
            ) : null}
            <label className="grid gap-1">
              {gt`Voice description`}
              <Textarea
                value={form.description}
                maxLength={16384}
                rows={4}
                placeholder={gt`Warm, grounded, conversational. Crisp diction and an unhurried pace.`}
                onChange={(event) => studio.configure({ description: event.currentTarget.value })}
              />
            </label>
            {designing ? (
              <label className="grid gap-1">
                {gt`Refinement`}
                <Textarea
                  rows={1}
                  value={form.refinement}
                  placeholder={gt`Slightly warmer, 10% brisker`}
                  onChange={(event) => studio.configure({ refinement: event.currentTarget.value })}
                />
              </label>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <label>
                {gt`Language`}
                <Textarea
                  rows={1}
                  maxLength={256}
                  value={form.language}
                  onChange={(event) => studio.configure({ language: event.currentTarget.value })}
                />
              </label>
              <label>
                {gt`Accent`}
                <Textarea
                  rows={1}
                  maxLength={1024}
                  value={form.accent}
                  onChange={(event) => studio.configure({ accent: event.currentTarget.value })}
                />
              </label>
            </div>
            {designing ? (
              <div className="flex gap-2 items-center">
                {gt`Takes`}
                {([2, 3] as const).map((takes) => (
                  <Button
                    key={takes}
                    size="sm"
                    variant={takes === form.takes ? "default" : "outline"}
                    onClick={() => studio.configure({ takes })}
                  >
                    {takes}
                  </Button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
        {!cloning ? (
          <>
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
              onClick={() => void studio.submit(randomUUID(), text, voice)}
            >
              {designing ? gt`Generate takes` : gt`Generate speech`}
            </Button>
          </>
        ) : null}
        {(cloning || designing) && status?.cloneEngines?.length ? (
          <>
            <strong className="border-t pt-3">{gt`Lock a reference`}</strong>
            <p className="text-xs text-muted-foreground">{gt`Use a clip up to 30 seconds long. Locked voices stay private until you delete them.`}</p>
            <label>
              {gt`Voice name`}
              <Textarea
                rows={1}
                maxLength={100}
                value={form.name}
                onChange={(event) => studio.configure({ name: event.currentTarget.value })}
              />
            </label>
            <div className="flex gap-2 flex-wrap">
              {status.cloneEngines.map((cloneEngine) => (
                <Button
                  size="sm"
                  key={cloneEngine}
                  variant={cloneEngine === studio.cloneEngine() ? "default" : "outline"}
                  onClick={() => studio.configure({ cloneEngine })}
                >
                  {engineName(cloneEngine)}
                </Button>
              ))}
            </div>
            {cloning ? (
              <>
                <label>
                  {gt`Reference transcript`}
                  <Textarea
                    maxLength={2000}
                    value={form.transcript}
                    onChange={(event) =>
                      studio.configure({ transcript: event.currentTarget.value })
                    }
                  />
                </label>
                {attachments.map((file) => (
                  <Button
                    variant="outline"
                    disabled={!canLock || !form.transcript.trim()}
                    key={file.id}
                    onClick={() => {
                      if (rights()) void studio.lock(randomUUID(), { attachment: file.id });
                    }}
                  >
                    {gt`Lock attachment`} · <span className="truncate">{file.name}</span>
                  </Button>
                ))}
              </>
            ) : null}
          </>
        ) : null}
      </div>
      {!designing ? (
        <div className="grid gap-2 border-t pt-3">
          <strong>{cloning ? gt`Reference audio` : gt`Transcribe`}</strong>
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
                  disabled={
                    busy ||
                    loading ||
                    source.size > 25 * 1024 * 1024 ||
                    (cloning && (!canLock || !form.transcript.trim()))
                  }
                  onClick={() =>
                    void transfer(async () => {
                      if (cloning) {
                        if (!rights()) return;
                        await studio.lock(randomUUID(), { bytes: await source.arrayBuffer() });
                      } else await studio.upload(randomUUID(), await source.arrayBuffer());
                      setSource(undefined);
                    })
                  }
                >
                  {cloning ? gt`Lock as reference` : gt`Transcribe`}
                </Button>
                <Button variant="ghost" onClick={() => setSource(undefined)}>{gt`Discard`}</Button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{gt`Selected text and audio go to mini-2 via TruSphere. Private results expire after 7 days. Copies added to a thread follow its retention.`}</p>
      {notice ? <p role="alert">{notice}</p> : null}
      <h3 className="border-t pt-3 font-medium">{gt`Jobs & history`}</h3>
      {jobs.length === 0 ? (
        <p className="text-muted-foreground">{gt`No jobs in this thread yet.`}</p>
      ) : null}
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
        {jobs.map((job) => (
          <div key={job.id} className="grid min-w-0 content-start gap-2 rounded-lg border p-3">
            <div>
              {job.take ? gt`Take` + " " + job.take + " · " : ""}
              {job.engine
                ? engineName(job.engine)
                : job.voice
                  ? presetName(job.voice)
                  : gt`Transcript`}{" "}
              · {job.state}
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
                        job.kind !== "transcribe"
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
            {job.kind === "design" &&
            job.state === "succeeded" &&
            designing &&
            studio.cloneEngine() ? (
              <Button
                variant="outline"
                disabled={!canLock}
                onClick={() => {
                  if (rights()) void studio.lock(randomUUID(), { take: job.id });
                }}
              >{gt`Lock as reference`}</Button>
            ) : null}
            {result?.job.id === job.id ? (
              <Review key={job.id} result={result} threadRef={threadRef} />
            ) : null}
          </div>
        ))}
      </div>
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
