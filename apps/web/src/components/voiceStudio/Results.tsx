import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import {
  Download,
  Paperclip,
  AudioLines,
  Clapperboard,
  Check,
  Trash2,
  RotateCcw,
} from "lucide-react";
import {
  audioJob,
  voiceTime,
  isActiveVoiceJob,
  type voiceSession,
} from "@t3tools/client-runtime/state/voice-studio";
import type { VoiceAsset, VoiceJob, VoiceCue } from "@t3tools/contracts/voiceStudio";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useComposerDraftStore, useComposerThreadDraft } from "~/composerDraftStore";
import { randomUUID } from "~/lib/randomUUID";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { openVoiceTake } from "../studio/useStudioDocument";
import { Waveform } from "./Waveform";

type Studio = ReturnType<typeof voiceSession>;
type Target = { scope: string | undefined; threadRef: ScopedThreadRef | undefined };
function save(file: File) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function Attach({
  threadRef,
  file,
  text,
}: {
  threadRef: ScopedThreadRef;
  file?: File;
  text?: string;
}) {
  const gt = useGT();
  const draft = useComposerThreadDraft(threadRef);
  const [added, setAdded] = useState(false);
  return (
    <Button
      variant="outline"
      size="xs"
      disabled={added}
      onClick={() => {
        const store = useComposerDraftStore.getState();
        if (file) {
          const result = store.addFiles(threadRef, [
            {
              type: "file",
              id: randomUUID(),
              name: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              file,
            },
          ]);
          if (!result.committedIds.length) return;
        } else store.setPrompt(threadRef, [draft.prompt, text].filter(Boolean).join("\n"));
        setAdded(true);
      }}
    >
      {added ? <Check /> : <Paperclip />}
      {added ? gt`Added to draft` : file ? gt`Attach to thread` : gt`Insert into thread`}
    </Button>
  );
}
function Track({
  studio,
  job,
  asset,
  scope,
  threadRef,
  solo,
  setSolo,
}: {
  studio: Studio;
  job: VoiceJob;
  asset: VoiceAsset | undefined;
  solo: string;
  setSolo: (name: string) => void;
} & Target) {
  const gt = useGT();
  const { download } = studio;
  const [file, setFile] = useState<File>();
  const [error, setError] = useState(false);
  const name = asset ?? (job.kind === "separateStems" ? "vocals" : job.kind);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch only the selected encrypted result and ignore late reads after switching.
  useEffect(() => {
    let current = true;
    void download(job, asset)
      .then((bytes) => {
        if (current)
          setFile(
            new File([bytes], name + "-" + job.id.slice(0, 8) + ".wav", { type: "audio/wav" }),
          );
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [download, job, asset, name]);
  if (!file)
    return (
      <p className="text-xs text-muted-foreground">
        {error ? gt`Audio unavailable` : gt`Loading audio…`}
      </p>
    );
  const stem = job.kind === "separateStems";
  return (
    <div className="grid min-w-0 gap-2">
      {stem ? <strong className="text-xs capitalize">{name}</strong> : null}
      <Waveform
        file={file}
        autoPlay={studio.snapshot().form.mode === "clone"}
        dimmed={!!solo && solo !== name}
        {...(stem ? { solo: solo === name, onSolo: () => setSolo(solo === name ? "" : name) } : {})}
      />
      <div className="flex flex-wrap gap-1">
        <Button variant="outline" size="xs" onClick={() => save(file)}>
          <Download />
          {gt`Download`}
        </Button>
        {threadRef ? <Attach threadRef={threadRef} file={file} /> : null}
        {scope ? (
          <>
            <Button
              variant="ghost"
              size="xs"
              aria-label={gt`Open in SoundCraft`}
              onClick={() =>
                void file
                  .arrayBuffer()
                  .then((b) => openVoiceTake(scope, "soundcraft", file.name, b))
              }
            >
              <AudioLines />
              SoundCraft
            </Button>
            <Button
              variant="ghost"
              size="xs"
              aria-label={gt`Open in FilmCraft`}
              onClick={() =>
                void file.arrayBuffer().then((b) => openVoiceTake(scope, "filmcraft", file.name, b))
              }
            >
              <Clapperboard />
              FilmCraft
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
function Timing({
  studio,
  job,
  threadRef,
  onText,
}: {
  studio: Studio;
  job: VoiceJob;
  threadRef: ScopedThreadRef | undefined;
  onText: (t: string) => void;
}) {
  const gt = useGT();
  const { download, readCues } = studio;
  const [cues, setCues] = useState<readonly VoiceCue[]>([]);
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Timings are private media fetched only on review.
  useEffect(() => {
    let live = true;
    async function read() {
      const items =
        job.kind === "translation" || job.assets?.some((a) => a.name === "manifest")
          ? await readCues(job)
          : [];
      const content =
        job.kind === "transcribe"
          ? new TextDecoder().decode(await download(job))
          : items.map((c) => c.text).join("\n");
      if (live) {
        setCues(items);
        setText(content);
      }
    }
    void read().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [readCues, download, job]);
  if (failed) return <p role="alert">{gt`Unable to load transcript.`}</p>;
  return (
    <div className="grid gap-2">
      <div className="max-h-52 space-y-2 overflow-auto text-xs">
        {cues.map((c) => (
          <p key={c.start + "-" + c.end}>
            <span className="me-2 font-mono text-muted-foreground">
              {voiceTime(c.start)} – {voiceTime(c.end)}
            </span>
            {[c.chapter, c.speaker, c.text].filter(Boolean).join(" · ")}
          </p>
        ))}
      </div>
      {job.kind === "transcribe" ? (
        <Textarea
          aria-label={gt`Transcript`}
          rows={4}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
        />
      ) : null}
      <div className="flex flex-wrap gap-1">
        {threadRef && job.kind === "transcribe" ? (
          <Attach threadRef={threadRef} text={text} />
        ) : null}
        {job.kind === "transcribe" ? (
          <>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void navigator.clipboard.writeText(text)}
            >{gt`Copy`}</Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => save(new File([text], "transcript.txt"))}
            >{gt`Export text`}</Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                onText(text);
                void studio.mode("speak");
              }}
            >{gt`Send to Speak`}</Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => studio.sendToDub(cues)}
            >{gt`Send to Dubbing`}</Button>
          </>
        ) : null}
        {job.kind === "translation" ? (
          <Button
            size="sm"
            disabled={!cues.length}
            onClick={() => studio.configure({ segments: cues, mode: "dub" })}
          >{gt`Edit translation`}</Button>
        ) : null}
        {cues.length ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => save(new File([JSON.stringify(cues, null, 2)], "timings.json"))}
          >{gt`Export timings`}</Button>
        ) : null}
      </div>
    </div>
  );
}
export function Result({
  job,
  studio,
  scope,
  threadRef,
  onText,
  lock,
  retry,
  expanded,
}: {
  job: VoiceJob;
  studio: Studio;
  onText: (text: string) => void;
  lock: (id: string, tandem: boolean) => void;
  retry: (id: string) => void;
  expanded: boolean;
} & Target) {
  const gt = useGT();
  const [show, setShow] = useState(expanded);
  const [original, setOriginal] = useState(false);
  const [solo, setSolo] = useState("");
  const active = isActiveVoiceJob(job),
    ok = job.state === "succeeded";
  const { form, busy } = studio.snapshot();
  const titles = {
    generate: gt`Speech`,
    clone: gt`Reference voice`,
    design: gt`Audition`,
    cleanup: gt`Cleaned audio`,
    separateStems: gt`Stems`,
    renderScript: gt`Dialogue master`,
    transcribe: gt`Transcript`,
    dub: gt`Dubbed audio`,
    translation: gt`Translation`,
  };
  return (
    <article className="grid min-w-0 content-start gap-3 rounded-xl border bg-background p-3">
      <div className="flex items-center gap-2 text-xs">
        <span
          className={
            ok
              ? "size-1.5 rounded-full bg-success"
              : active
                ? "size-1.5 rounded-full bg-warning"
                : "size-1.5 rounded-full bg-destructive"
          }
        />
        <strong>
          {titles[job.kind]} {job.take}
        </strong>
        <span className="me-auto truncate text-muted-foreground">
          {job.seed != null
            ? gt`Seed` + " " + job.seed
            : ok
              ? new Date(job.created * 1000).toLocaleTimeString()
              : job.state}
        </span>
        {ok && !show ? (
          <Button size="xs" variant="outline" onClick={() => setShow(true)}>{gt`Review`}</Button>
        ) : null}
        {studio.canRetry(job.id) && !active ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Retry`}
            disabled={busy}
            onClick={() => retry(job.id)}
          >
            <RotateCcw />
          </Button>
        ) : null}
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={active ? gt`Cancel` : gt`Delete`}
          disabled={busy}
          onClick={() => {
            if (studio.thread && (active || window.confirm(gt`Delete this private result?`)))
              void studio.run({
                op: active ? "cancel" : "delete",
                thread: studio.thread,
                id: job.id,
              });
          }}
        >
          <Trash2 />
        </Button>
      </div>
      {ok && show ? (
        <>
          {job.kind === "dub" ? (
            <div className="flex gap-1">
              {[false, true].map((v) => (
                <Button
                  key={String(v)}
                  size="xs"
                  variant={original === v ? "default" : "outline"}
                  onClick={() => setOriginal(v)}
                >
                  {v ? gt`Original` : gt`Dubbed`}
                </Button>
              ))}
            </div>
          ) : null}
          {audioJob(job)
            ? (job.kind === "separateStems"
                ? [undefined, ...(job.assets ?? []).map((a) => a.name)]
                : [original ? ("original" as const) : undefined]
              ).map((asset) => (
                <Track
                  key={asset ?? "main"}
                  {...{ asset, studio, job, scope, threadRef, solo, setSolo }}
                />
              ))
            : null}
          {!audioJob(job) || job.kind === "renderScript" || job.kind === "dub" ? (
            <Timing {...{ studio, job, threadRef, onText }} />
          ) : null}
          {job.kind === "design" ? (
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void studio.refine(job).then((t) => {
                    if (t) onText(t);
                  })
                }
              >{gt`Refine from this`}</Button>
              {studio.cloneEngine() ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || !form.name.trim()}
                    onClick={() => lock(job.id, false)}
                  >{gt`Lock as reference`}</Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy || !form.name.trim()}
                    onClick={() => lock(job.id, true)}
                  >{gt`Use in Tandem`}</Button>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </article>
  );
}
