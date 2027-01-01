import { useEffect, useState } from "react";
import { useGT, useMessages } from "gt-react";
import {
  AudioLines,
  Orbit,
  Mic,
  FileText,
  SlidersHorizontal,
  BookOpen,
  Languages,
  History,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  Plus,
  Trash2,
  Play,
  Lock,
  ArrowRight,
} from "lucide-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  audioJob,
  engineName,
  scriptStats,
  voiceTime,
  voiceModes,
  voiceModeNames,
  type voiceSession,
} from "@t3tools/client-runtime/state/voice-studio";
import type { VoicePreset } from "@t3tools/contracts/voiceStudio";
import { randomUUID } from "~/lib/randomUUID";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectItem, SelectPopup } from "../ui/select";
import { useVoiceScripts } from "./script";
import { MediaInput, ProjectAudio } from "./MediaInput";
import { Result } from "./Results";

const icons = {
  speak: AudioLines,
  design: Orbit,
  clone: Mic,
  transcribe: FileText,
  cleanup: SlidersHorizontal,
  script: BookOpen,
  dub: Languages,
  history: History,
};
const languages = [
  "English",
  "Spanish",
  "French",
  "German",
  "Italian",
  "Portuguese",
  "Japanese",
  "Chinese",
  "Korean",
  "Russian",
];
const row = "flex flex-wrap items-center gap-2";
const card = "grid min-w-0 content-start gap-4 rounded-xl border bg-background p-4 shadow-xs";
function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  name = String,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  name?: (v: T) => string;
}) {
  return (
    <div className="grid min-w-0 flex-1 gap-1.5 text-xs text-muted-foreground">
      <span>{label}</span>
      <Select
        value={value}
        items={options.map((id) => ({ value: id, label: name(id) }))}
        onValueChange={(v) => {
          if (v !== null) onChange(v);
        }}
      >
        <SelectTrigger aria-label={label} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {options.map((id) => (
            <SelectItem key={id} value={id}>
              {name(id)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
type Props = {
  studio: ReturnType<typeof voiceSession>;
  threadRef: ScopedThreadRef | undefined;
  scope: string | undefined;
  environmentId: EnvironmentId | undefined;
  workspaceRoot: string | null | undefined;
};
export function Workspace({ studio, threadRef, scope, environmentId, workspaceRoot }: Props) {
  const gt = useGT(),
    m = useMessages();
  const { form, status, busy, error, jobs, attachments } = studio.snapshot();
  const { mode } = form;
  const key = threadRef ? scopedThreadKey(threadRef) : String(environmentId) + "::" + scope;
  const text = useVoiceScripts((state) => state[key]?.text ?? "");
  const setText = (value: string) => useVoiceScripts.setState({ [key]: { text: value } });
  const [preset, setPreset] = useState<VoicePreset>();
  const [source, setSource] = useState<File>();
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const voice = preset ?? status?.voice ?? "af_heart";
  const active = studio.choice() ?? voice;
  const library = studio.voiceOptions();
  const choices = library.map((o) => o.id);
  const display = (id: string) => library.find((o) => o.id === id)?.name ?? id;
  const pickVoice = (id: string) => {
    if (id === "af_heart" || id === "am_michael") {
      setPreset(id);
      studio.choose(null);
    } else studio.choose(id);
  };
  const { words, seconds } = scriptStats(text, form.speed);
  const waiting = busy || loading;
  const { configure } = studio;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An assistant action may target a Studio tab already open in a different mode.
  useEffect(
    () =>
      useVoiceScripts.subscribe((next, prev) => {
        if (next[key] !== prev[key] && next[key]?.fromMessage) configure({ mode: "speak" });
      }),
    [configure, key],
  );
  const design = mode === "design",
    clone = mode === "clone",
    dub = mode === "dub",
    cleanup = mode === "cleanup";
  const features = status?.workflows ?? [];
  const titles = {
    speak: gt`Text to speech`,
    design: gt`Design & audition`,
    clone: gt`Voices & clone`,
    transcribe: gt`Transcribe`,
    cleanup: gt`Cleanup & stems`,
    script: gt`Script & audiobooks`,
    dub: gt`Dubbing`,
    history: gt`Private takes`,
  };
  const descriptions = {
    speak: gt`Write a script and choose how it sounds.`,
    design: gt`Describe the voice, then compare seeded readings.`,
    clone: gt`Preview a voice or save a private reference.`,
    transcribe: gt`Turn a recording into timestamped text.`,
    cleanup: gt`Polish a recording or isolate individual tracks.`,
    script: gt`Cast each line and render one continuous track.`,
    dub: gt`Translate the speech, edit the lines and fit them to the original timing.`,
    history: gt`Private results expire after 7 days.`,
  };
  async function perform(task: () => Promise<unknown>) {
    setLoading(true);
    setNotice("");
    try {
      await task();
    } catch {
      setNotice(gt`Transfer failed. Check the file size and connection.`);
    }
    setLoading(false);
  }
  const consent = () =>
    window.confirm(
      gt`I have permission to reuse this voice. Keep the encrypted reference until I delete it?`,
    );
  function lock(id: string, tandem: boolean) {
    if (!consent()) return;
    void perform(async () => {
      const result = await studio.lock(randomUUID(), { take: id });
      if (result && "release" in result) {
        const profile = result.profiles?.find((p) => p.name === form.name.trim());
        if (profile && tandem) {
          if (profile.live) await studio.enableTandem(profile.id);
          else setNotice(gt`Reference saved. This voice is unavailable for Tandem.`);
        }
      }
    });
  }
  const process = (preview: boolean) => {
    if (!source) return;
    const auto = dub && !preview && form.auto;
    if (auto && !window.confirm(gt`I have permission to clone the speakers in this recording.`))
      return;
    void perform(async () => {
      const bytes = await source.arrayBuffer();
      if (clone) {
        if (consent()) await studio.lock(randomUUID(), { bytes });
        return;
      }
      await studio.upload(randomUUID(), bytes, studio.workflow(voice, preview, auto));
    });
  };
  const results = studio.visibleJobs();
  const setFile = (file?: File) => {
    setSource(file);
    studio.replaceSource();
  };
  const voicePicker = (
    <Pick
      label={gt`Voice`}
      value={active}
      options={choices}
      name={display}
      onChange={(id) => {
        pickVoice(id);
        configure({ mode });
      }}
    />
  );
  const cloneFields = studio.cloneEngine() ? (
    <div className={row}>
      <label className="grid min-w-36 flex-1 gap-1.5 text-xs text-muted-foreground">
        {gt`Voice name`}
        <Input
          aria-label={gt`Voice name`}
          placeholder={gt`Narrator`}
          value={form.name}
          onChange={(e) => configure({ name: e.currentTarget.value })}
        />
      </label>
      <Pick
        label={gt`Reference engine`}
        value={studio.cloneEngine()!}
        options={status?.cloneEngines ?? []}
        onChange={(cloneEngine) => configure({ cloneEngine })}
        name={engineName}
      />
    </div>
  ) : null;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 text-sm text-foreground">
      <nav
        aria-label={gt`Voice tools`}
        className="grid shrink-0 grid-cols-4 gap-1 border-b bg-background p-1.5 @3xl:grid-cols-8"
      >
        {voiceModes.map((id) => {
          const Icon = icons[id];
          return (
            <button
              key={id}
              type="button"
              aria-pressed={id === mode}
              onClick={() => {
                setNotice("");
                void studio.mode(id);
              }}
              className="flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-center text-xs leading-tight text-muted-foreground hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-medium aria-pressed:text-primary"
            >
              <Icon className="size-4" />
              {m(voiceModeNames[id])}
            </button>
          );
        })}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto grid max-w-5xl gap-4 p-4 @2xl:gap-5 @2xl:p-6">
          <header className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">{titles[mode]}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{descriptions[mode]}</p>
            </div>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Refresh`}
              disabled={waiting}
              onClick={() => void studio.run({ op: "status" })}
            >
              <RefreshCw />
            </Button>
          </header>
          {error || notice ? (
            <p role="alert" className="text-xs text-destructive">
              {error ?? notice}
            </p>
          ) : null}
          {status ? (
            <>
              <div className="grid min-w-0 gap-4">
                {mode === "speak" || design ? (
                  <section className={card}>
                    {design ? (
                      <>
                        <label className="grid gap-2 font-medium">
                          {gt`Voice description`}
                          <Textarea
                            aria-label={gt`Voice description`}
                            rows={4}
                            placeholder={gt`Warm, grounded and conversational, with a little texture.`}
                            value={form.description}
                            onChange={(e) => configure({ description: e.currentTarget.value })}
                          />
                        </label>
                        <div className={row}>
                          {[
                            gt`Warmer`,
                            gt`More expressive`,
                            gt`Slower pace`,
                            gt`Crisper diction`,
                          ].map((chip) => (
                            <Button
                              key={chip}
                              variant="outline"
                              size="xs-pill"
                              onClick={() =>
                                configure({
                                  refinement: [form.refinement, chip].filter(Boolean).join(", "),
                                })
                              }
                            >
                              <Plus />
                              {chip}
                            </Button>
                          ))}
                        </div>
                        <Input
                          aria-label={gt`Refinement`}
                          value={form.refinement}
                          placeholder={gt`Refine the delivery…`}
                          onChange={(e) => configure({ refinement: e.currentTarget.value })}
                        />
                        <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
                          <Pick
                            label={gt`Language`}
                            value={form.language}
                            options={[...new Set([form.language, ...languages])]}
                            onChange={(language) => configure({ language, accent: "" })}
                          />
                          <label className="grid gap-1.5 text-xs text-muted-foreground">
                            {gt`Accent`}
                            <Input
                              list="voice-accents"
                              value={form.accent}
                              placeholder={gt`Native`}
                              onChange={(e) => configure({ accent: e.currentTarget.value })}
                            />
                            <datalist id="voice-accents">
                              {[
                                "General American",
                                "British",
                                "Australian",
                                "Canadian",
                                "Irish",
                              ].map((a) => (
                                <option key={a} value={a} />
                              ))}
                            </datalist>
                          </label>
                          {studio.engine() ? (
                            <Pick
                              label={gt`Design engine`}
                              value={studio.engine()!}
                              options={status.designEngines ?? []}
                              name={engineName}
                              onChange={(engine) => configure({ engine })}
                            />
                          ) : (
                            <p>{gt`No design engine installed.`}</p>
                          )}
                          <Pick
                            label={gt`Variations`}
                            value={String(form.takes)}
                            options={["2", "3", "4"]}
                            onChange={(v) =>
                              configure({ takes: v === "2" ? 2 : v === "3" ? 3 : 4 })
                            }
                          />
                        </div>
                      </>
                    ) : (
                      <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
                        {voicePicker}
                        <Pick
                          label={gt`Style`}
                          options={["natural", "bright", "soft"] as const}
                          value={form.style}
                          name={(v) =>
                            ({ natural: gt`Natural`, bright: gt`Bright`, soft: gt`Soft` })[v]
                          }
                          onChange={(style) => configure({ style })}
                        />
                        <label className="col-span-2 grid gap-1.5 text-xs text-muted-foreground @xl:col-span-1">
                          <span className="flex justify-between">
                            {gt`Speed`}
                            <span className="font-mono text-foreground">
                              {form.speed.toFixed(2)}×
                            </span>
                          </span>
                          <input
                            className="h-7 w-full accent-primary"
                            type="range"
                            min=".5"
                            max="2"
                            step=".05"
                            value={form.speed}
                            onChange={(e) => configure({ speed: e.currentTarget.valueAsNumber })}
                          />
                        </label>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <strong>{design ? gt`Sample script` : gt`Script`}</strong>
                      <Button
                        size="xs-pill"
                        variant="secondary"
                        onClick={() => void studio.mode("clone")}
                      >
                        {studio.choice() ? <Lock /> : <AudioLines />}
                        {display(active)}
                      </Button>
                    </div>
                    <Textarea
                      rows={design ? 3 : 8}
                      value={text}
                      aria-label={gt`Speak`}
                      placeholder={gt`Type or paste what you want to hear…`}
                      onChange={(e) => setText(e.currentTarget.value)}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {text.length} / 2000 · {words} {gt`words`} · ~{voiceTime(seconds)}
                      </span>
                      <Button
                        disabled={
                          waiting ||
                          !text.trim() ||
                          text.length > 2000 ||
                          (design && !studio.engine())
                        }
                        onClick={() => void studio.submit(randomUUID(), text, voice)}
                      >
                        <AudioLines />
                        {design ? gt`Generate takes` : gt`Generate speech`}
                      </Button>
                    </div>
                    {design ? (
                      <>
                        {cloneFields}
                        <div className={row}>
                          {status.profiles?.map((p) => (
                            <Button
                              variant="outline"
                              size="xs"
                              key={p.id}
                              onClick={() => pickVoice(p.id)}
                            >
                              {p.name}
                              <ArrowRight />
                            </Button>
                          ))}
                        </div>
                      </>
                    ) : null}
                  </section>
                ) : null}
                {clone ? (
                  <div className="grid gap-3 @xl:grid-cols-2">
                    {library.map((item) => {
                      const profile = status.profiles?.find((p) => p.id === item.id);
                      return (
                        <div
                          key={item.id}
                          className="grid gap-2 rounded-xl border bg-background p-3"
                        >
                          <div className={row}>
                            <span className="grid size-8 place-items-center rounded-full bg-primary/10 font-semibold text-primary">
                              {item.name.slice(0, 1)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <strong>{item.name}</strong>
                              <p className="text-xs text-muted-foreground">
                                {profile ? engineName(profile.engine) : gt`Kokoro preset`}
                                {status.tandem && (status.selected ?? status.voice) === item.id
                                  ? gt` · Tandem`
                                  : ""}
                              </p>
                            </div>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => pickVoice(item.id)}
                            >{gt`Use voice`}</Button>
                          </div>
                          <div className={row}>
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={waiting}
                              onClick={() => {
                                void studio.preview(
                                  randomUUID(),
                                  item.id,
                                  text.trim().slice(0, 2000) ||
                                    gt`Welcome to Voice Studio. Here is how I sound.`,
                                );
                              }}
                            >
                              <Play />
                              {gt`Preview`}
                            </Button>
                            {profile ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() =>
                                    void studio.run({ op: "inspectProfile", id: item.id })
                                  }
                                >{gt`Refine`}</Button>
                                {profile.live ? (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() =>
                                      status.tandem && status.selected === profile.id
                                        ? void studio.run({ op: "tandem", enabled: false })
                                        : void studio.enableTandem(profile.id)
                                    }
                                  >
                                    {status.tandem && status.selected === profile.id
                                      ? gt`Disconnect Tandem`
                                      : gt`Use in Tandem`}
                                  </Button>
                                ) : null}
                                <Button
                                  variant="ghost-destructive"
                                  size="icon-sm"
                                  aria-label={gt`Delete reference`}
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        gt`Delete this reference and cancel its pending clones?`,
                                      )
                                    )
                                      void studio.run({ op: "revoke", id: item.id });
                                  }}
                                >
                                  <Trash2 />
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                {mode === "script" ? (
                  <section className={card}>
                    <div className={row}>
                      {voicePicker}
                      <label className="grid flex-1 gap-1.5 text-xs text-muted-foreground">
                        {gt`Pause (ms)`}
                        <Input
                          type="number"
                          min={0}
                          value={form.pauseMs}
                          onChange={(e) =>
                            configure({ pauseMs: Math.max(0, Number(e.target.value)) })
                          }
                        />
                      </label>
                    </div>
                    {form.lines.map((line, i) => (
                      <div key={line.id} className="grid gap-2 border-t pt-3">
                        <div className={row}>
                          <strong className="me-auto">
                            {gt`Line`} {i + 1}
                          </strong>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={gt`Move up`}
                            disabled={!i}
                            onClick={() => studio.moveLine(i, -1)}
                          >
                            <ArrowUp />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={gt`Move down`}
                            disabled={i === form.lines.length - 1}
                            onClick={() => studio.moveLine(i, 1)}
                          >
                            <ArrowDown />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={gt`Remove line`}
                            onClick={() => studio.moveLine(i, 0)}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            aria-label={gt`Chapter`}
                            placeholder={gt`Chapter`}
                            value={line.chapter}
                            onChange={(e) => studio.changeLine(i, { chapter: e.target.value })}
                          />
                          <Input
                            aria-label={gt`Speaker`}
                            placeholder={gt`Speaker`}
                            value={line.speaker}
                            onChange={(e) => studio.changeLine(i, { speaker: e.target.value })}
                          />
                        </div>
                        <Textarea
                          rows={3}
                          aria-label={gt`Dialogue`}
                          placeholder={gt`Write a line of dialogue…`}
                          value={line.text}
                          onChange={(e) => studio.changeLine(i, { text: e.target.value })}
                        />
                        <div className="flex items-end gap-3">
                          <Pick
                            label={gt`Line voice`}
                            value={line.voice}
                            options={choices}
                            name={display}
                            onChange={(voice) => studio.changeLine(i, { voice })}
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={waiting || !line.text.trim()}
                            onClick={() => void studio.render(randomUUID(), i)}
                          >
                            <Play />
                            {gt`Preview`}
                          </Button>
                        </div>
                      </div>
                    ))}
                    <div className="flex flex-wrap justify-between gap-2">
                      <Button variant="outline" onClick={() => studio.addLine(active)}>
                        <Plus />
                        {gt`Add line`}
                      </Button>
                      <Button
                        disabled={
                          waiting ||
                          !form.lines.length ||
                          form.lines.some((l) => !l.text.trim() || l.text.length > 2000)
                        }
                        onClick={() => void studio.render(randomUUID())}
                      >{gt`Render master`}</Button>
                    </div>
                  </section>
                ) : null}
                {clone || mode === "transcribe" || cleanup || dub ? (
                  <section className={card}>
                    {clone ? (
                      <>
                        <strong>{gt`Clone a voice`}</strong>
                        {cloneFields}
                        <Textarea
                          rows={2}
                          aria-label={gt`Reference transcript`}
                          value={form.transcript}
                          placeholder={gt`Exact words in the recording…`}
                          onChange={(e) => configure({ transcript: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{gt`Use up to 30 seconds. References stay encrypted until revoked.`}</p>
                        {attachments.map((file) => (
                          <Button
                            key={file.id}
                            variant="outline"
                            disabled={!form.name.trim() || !form.transcript.trim()}
                            onClick={() => {
                              if (consent())
                                void studio.lock(randomUUID(), { attachment: file.id });
                            }}
                          >
                            {gt`Lock attachment`} · {file.name}
                          </Button>
                        ))}
                      </>
                    ) : null}
                    <MediaInput file={source} onFile={setFile} />
                    {workspaceRoot && environmentId ? (
                      <ProjectAudio
                        cwd={workspaceRoot}
                        environmentId={environmentId}
                        onFile={setFile}
                      />
                    ) : null}
                    {jobs.some((j) => audioJob(j) && j.state === "succeeded") ? (
                      <Pick
                        label={gt`Use a previous take`}
                        value=""
                        options={[
                          "",
                          ...jobs
                            .filter((j) => audioJob(j) && j.state === "succeeded")
                            .map((j) => j.id),
                        ]}
                        name={(id) => {
                          const j = jobs.find((item) => item.id === id);
                          return j
                            ? j.kind + " · " + new Date(j.created * 1000).toLocaleString()
                            : gt`Choose a take…`;
                        }}
                        onChange={(id) => {
                          const j = jobs.find((job) => job.id === id);
                          if (j)
                            void perform(async () =>
                              setFile(
                                new File([await studio.download(j)], j.kind + ".wav", {
                                  type: "audio/wav",
                                }),
                              ),
                            );
                        }}
                      />
                    ) : null}
                    {mode === "transcribe" ? (
                      <Pick
                        label={gt`Speech recognition`}
                        value={form.asr}
                        options={
                          features.includes("parakeet")
                            ? (["whisper", "parakeet"] as const)
                            : (["whisper"] as const)
                        }
                        name={(v) => (v === "whisper" ? "Whisper" : "Parakeet")}
                        onChange={(asr) => configure({ asr })}
                      />
                    ) : null}
                    {cleanup ? (
                      <>
                        <Pick
                          label={gt`Processing`}
                          value={form.process}
                          options={
                            features.includes("demucs")
                              ? (["enhance", "denoise", "vocals", "four"] as const)
                              : (["enhance", "denoise"] as const)
                          }
                          name={(v) =>
                            ({
                              enhance: gt`Speech enhance`,
                              denoise: gt`Denoise`,
                              vocals: gt`Vocals + accompaniment`,
                              four: gt`Vocals, drums, bass & other`,
                            })[v]
                          }
                          onChange={(process) => configure({ process })}
                        />
                        {!features.includes("demucs") ? (
                          <p className="text-xs text-muted-foreground">{gt`Stem separation is unavailable on this worker.`}</p>
                        ) : null}
                      </>
                    ) : null}
                    {dub ? (
                      <>
                        <div className={row}>
                          <Pick
                            label={gt`Target language`}
                            options={languages}
                            value={form.target}
                            onChange={(target) => configure({ target, segments: [] })}
                          />
                          <Pick
                            label={gt`Dub voice`}
                            value={form.auto ? "auto" : active}
                            options={
                              status.cloneEngines?.includes("qwenBase")
                                ? ["auto", ...choices]
                                : choices
                            }
                            name={(id) => (id === "auto" ? gt`Auto-clone speaker` : display(id))}
                            onChange={(id) => {
                              if (id !== "auto") pickVoice(id);
                              configure({ mode: "dub", auto: id === "auto" });
                            }}
                          />
                        </div>
                        <Button
                          variant="outline"
                          disabled={waiting || !source || !features.includes("translate")}
                          onClick={() => process(true)}
                        >
                          {features.includes("translate")
                            ? gt`Transcribe & translate`
                            : gt`Translation unavailable`}
                        </Button>
                        {form.segments.map((c, i) => (
                          <label key={c.start + "-" + c.end} className="grid gap-1 text-xs">
                            {voiceTime(c.start)} – {voiceTime(c.end)}
                            <Textarea
                              rows={2}
                              value={c.text}
                              onChange={(e) => studio.editCue(i, e.target.value)}
                            />
                          </label>
                        ))}
                      </>
                    ) : null}
                    <Button
                      disabled={
                        waiting ||
                        !source ||
                        (clone &&
                          (!form.name.trim() ||
                            !form.transcript.trim() ||
                            !studio.cloneEngine())) ||
                        (dub &&
                          (!form.segments.length || form.segments.some((c) => !c.text.trim())))
                      }
                      onClick={() => process(false)}
                    >
                      {clone
                        ? gt`Lock as reference`
                        : cleanup
                          ? gt`Process audio`
                          : dub
                            ? gt`Render dub`
                            : gt`Transcribe`}
                    </Button>
                  </section>
                ) : null}
                {mode === "history" ? (
                  <Pick
                    label={gt`Filter takes`}
                    value={form.filter}
                    options={["", ...new Set(jobs.flatMap((j) => [j.kind, j.state]))]}
                    name={(v) => v || gt`All jobs`}
                    onChange={(filter) => configure({ filter })}
                  />
                ) : null}
              </div>
              {results.length ? (
                <section className="grid gap-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-medium">{design ? gt`Auditions` : gt`Results`}</h3>
                    {mode !== "history" ? (
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        onClick={() => void studio.mode("history")}
                      >
                        {gt`All takes`}
                        <ArrowRight />
                      </Button>
                    ) : null}
                  </div>
                  <div className={design ? "grid gap-3 @lg:grid-cols-2" : "grid gap-3"}>
                    {results.map((job, i) => (
                      <Result
                        key={mode + job.id}
                        {...{ job, studio, scope, threadRef, lock }}
                        retry={(id) =>
                          void perform(() =>
                            studio.retry(
                              id,
                              randomUUID(),
                              source ? () => source.arrayBuffer() : undefined,
                            ),
                          )
                        }
                        onText={setText}
                        expanded={design || (mode !== "history" && i === 0)}
                      />
                    ))}
                  </div>
                </section>
              ) : mode === "history" ? (
                <p>{gt`No matching takes.`}</p>
              ) : null}
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Lock className="size-3 shrink-0" />
                {gt`Private via TruSphere · Results expire in 7 days`}
              </p>
            </>
          ) : !error ? (
            <p>{gt`Connecting to Voice Studio…`}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
