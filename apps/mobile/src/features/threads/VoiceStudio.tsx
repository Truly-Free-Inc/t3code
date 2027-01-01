import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VoicePreset, VoiceJob, VoiceAsset, VoiceCue } from "@t3tools/contracts/voiceStudio";
import {
  engineName,
  voiceModes,
  voiceModeNames,
  audioJob,
  voiceTime,
  voicePeaks,
  type VoicePeaks,
  scriptStats,
  voiceSession,
  isActiveVoiceJob,
  presetName,
} from "@t3tools/client-runtime/state/voice-studio";
import { runAtomCommand, atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react-native";
import { useMessages } from "gt-react-native";
import { View, ScrollView, TextInput, Alert } from "react-native";
import { shareAsync } from "expo-sharing";
import { File, Paths } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import {
  RecordingPresets,
  useAudioRecorder,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from "expo-audio";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { createGeneratedComposerAttachment } from "../../lib/composerImages";
import {
  getComposerDraftSnapshot,
  setComposerDraftText,
  appendComposerDraftAttachments,
} from "../../state/use-composer-drafts";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { AudioFilePreview } from "../files/AudioFilePreview";
type Preview = { uri: string; dispose: () => void; share: () => Promise<void> };
type Props = {
  environmentId: EnvironmentId;
  thread?: ThreadId;
  onClose?: () => void;
  name?: string;
};
export function VoiceStudio(props: Props) {
  const allowed = useAtomValue(serverEnvironment.voiceStudio.permissionAtom(props.environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  return allowed && config?.environment.capabilities.voiceStudio === 1 ? (
    <Panel {...props} key={props.environmentId + ":" + props.thread} />
  ) : null;
}
function Panel({ environmentId, thread, onClose, name }: Props) {
  const m = useMessages();
  const [session] = useState(() =>
    voiceSession(
      async (input) => {
        const result = await runAtomCommand(appAtomRegistry, serverEnvironment.voiceStudio, {
          environmentId,
          input,
        });
        if (result._tag !== "Success") throw new Error(atomCommandFailureMessage(result));
        return result.value;
      },
      () => {
        const base = appAtomRegistry.get(
          environmentSession.preparedConnectionValueAtom(environmentId),
        );
        return base._tag === "Some" ? base.value.httpBaseUrl : null;
      },
      thread,
      fetch,
    ),
  );
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot);
  const studio = { ...session, snapshot: () => snapshot };
  const { status, jobs, busy, error, brief, edited, form, attachments, formRevision } = snapshot;
  const draft = edited ?? brief;
  const [script, setScript] = useState("");
  const [transcript, setTranscript] = useState("");
  const [override, setOverride] = useState<VoicePreset>();
  const [recording, setRecording] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [added, setAdded] = useState(false);
  const [review, setReview] = useState<{
    job: VoiceJob;
    audio?: Preview;
    peaks?: VoicePeaks;
  }>();
  const [source, setSource] = useState<{ bytes: ArrayBuffer; audio: Preview }>();
  const alive = useRef(true);
  const voice = override ?? status?.voice;
  const mic = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const active = useRef(false);

  const release = useCallback(() => {
    if (active.current) {
      active.current = false;
      void setAudioModeAsync({ allowsRecording: false });
    }
  }, []);
  async function record() {
    if (recording) {
      await mic.stop();
      release();
      setRecording(false);
      if (!mic.uri) throw new Error();
      const file = new File(mic.uri);
      await file
        .arrayBuffer()
        .then((bytes) => reviewAudio(bytes))
        .finally(() => file.delete());
      return;
    }
    if (!(await requestRecordingPermissionsAsync()).granted || !alive.current) throw new Error();
    active.current = true;
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await mic.prepareToRecordAsync();
    if (!alive.current) {
      release();
      return;
    }
    mic.record();
    setRecording(true);
  }
  async function pick() {
    const result = await getDocumentAsync({
      type: ["audio/*", "video/*"],
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const file = new File(result.assets[0]!.uri);
    if (file.size > 26214400) {
      file.delete();
      throw new Error();
    }
    await file
      .arrayBuffer()
      .then((bytes) => reviewAudio(bytes, file.name))
      .finally(() => file.delete());
  }
  function preview(bytes: ArrayBuffer, name: string) {
    const file = new File(
      Paths.cache,
      randomUUID() +
        "." +
        name
          .split(".")
          .pop()
          ?.replace(/[^a-z0-9]/gi, ""),
    );
    file.create();
    file.write(new Uint8Array(bytes));
    return {
      uri: file.uri,
      share: () => shareAsync(file.uri, { mimeType: "audio/wav" }),
      dispose: () => {
        if (file.exists) file.delete();
      },
    };
  }
  async function insert(thread: ThreadId) {
    const key = scopedThreadKey(environmentId, thread);
    if (review?.audio) {
      const attachment = await createGeneratedComposerAttachment({
        name: review.job.id + ".wav",
        contents: new Uint8Array(await new File(review.audio.uri).arrayBuffer()),
        mimeType: "audio/wav",
        maxBytes: 52428800,
      });
      if (!alive.current) {
        new File(attachment.fileUri!).delete();
        return;
      }
      appendComposerDraftAttachments(key, [attachment], { appendReference: true });
    } else
      setComposerDraftText(
        key,
        [getComposerDraftSnapshot(key).text, transcript].filter(Boolean).join("\n"),
      );
    setAdded(true);
  }
  const confirmDelete = () =>
    new Promise<boolean>((resolve) =>
      Alert.alert(m(msg("Delete result?")), m(msg("The private copy will be removed.")), [
        { text: m(msg("Cancel")), onPress: () => resolve(false) },
        { text: m(msg("Delete")), style: "destructive", onPress: () => resolve(true) },
      ]),
    );
  const label = (text: string) => <Text className="text-foreground">{text}</Text>;
  const field = (initial: string, onChange: (value: string) => void) => (
    <TextInput
      className="min-h-24 rounded-xl bg-subtle p-3 text-foreground"
      defaultValue={initial}
      multiline
      onChangeText={onChange}
    />
  );
  const play = (uri: string, peaks?: VoicePeaks) => (
    <AudioFilePreview peaks={peaks} uri={uri} environmentId={environmentId} onRetry={() => {}} />
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release native microphone ownership on dismissal.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      release();
    };
  }, [release]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remove temporary playback files when the selection changes.
  useEffect(() => () => review?.audio?.dispose(), [review]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discard the reviewed source after submission or dismissal.
  useEffect(() => () => source?.audio.dispose(), [source]);
  async function perform(task: () => Promise<void>) {
    setLoading(true);
    setNotice("");
    try {
      await task();
    } catch {
      setNotice(
        m(msg("Unable to process audio. Check microphone access, file size and connection.")),
      );
    }
    setLoading(false);
  }
  async function reviewAudio(bytes: ArrayBuffer, fileName = "input.m4a") {
    if (bytes.byteLength > 26214400) throw new Error();
    const audio = await preview(bytes, fileName);
    if (!alive.current) {
      audio.dispose();
      return;
    }
    studio.replaceSource();
    setSource({ bytes, audio });
  }
  const [timing, setTiming] = useState<readonly VoiceCue[]>([]);
  async function open(job: VoiceJob, asset?: VoiceAsset) {
    if (job.kind === "translation") {
      studio.configure({ mode: "dub", segments: await studio.readCues(job) });
      return;
    }
    const bytes = await studio.download(job, asset);
    setTiming(
      job.assets?.some((item) => item.name === "manifest") ? await studio.readCues(job) : [],
    );
    setAdded(false);
    if (job.kind !== "transcribe") {
      const audio = await preview(bytes, "speech.wav");
      if (!alive.current) {
        audio.dispose();
        return;
      }
      setReview({ job, audio, peaks: voicePeaks(bytes) });
    } else {
      setTranscript(new TextDecoder().decode(bytes));
      setReview({ job });
    }
  }
  const confirmProfile = (title: string, message: string, remove = false) =>
    new Promise<boolean>((resolve) =>
      Alert.alert(title, message, [
        { text: m(msg("Cancel")), onPress: () => resolve(false) },
        { text: title, style: remove ? "destructive" : "default", onPress: () => resolve(true) },
      ]),
    );
  const designing = form.mode === "design";
  const cloning = form.mode === "clone";
  const canLock = !!form.name.trim() && !loading && !busy && !!studio.cloneEngine();
  const lock = async (
    input: { take: string } | { attachment: string } | { bytes: ArrayBuffer },
    tandem = false,
  ) => {
    if (
      await confirmProfile(
        m(msg("Lock as reference")),
        m(
          msg(
            "I have permission to reuse this voice. Keep the encrypted reference until I delete it?",
          ),
        ),
      )
    ) {
      const result = await studio.lock(randomUUID(), input);
      if (tandem && result && "release" in result) {
        const profile = result.profiles?.find((item) => item.name === form.name.trim());
        if (profile?.live) await studio.enableTandem(profile.id);
        else setNotice(m(msg("Reference saved. This voice is unavailable for Tandem.")));
      }
      if ("bytes" in input) {
        studio.replaceSource();
        setSource(undefined);
      }
    }
  };
  const designField = (
    key: "description" | "language" | "accent" | "refinement" | "name" | "transcript",
    title: string,
  ) => (
    <View key={key + formRevision} className="gap-2">
      {label(title)}
      {field(form[key], (value) => studio.configure({ [key]: value }))}
    </View>
  );

  const [level, setLevel] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sample the native microphone only while capturing audio.
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const db = mic.getStatus().metering ?? -60;
      setLevel(Math.max(0, Math.min(12, Math.round((db + 60) / 5))));
    }, 150);
    return () => clearInterval(timer);
  }, [recording, mic]);
  const stats = scriptStats(script, form.speed);
  const options = studio.voiceOptions();
  const features = status?.workflows ?? [];
  const dub = form.mode === "dub",
    cleanup = form.mode === "cleanup";
  const chooseVoice = (id: string) => {
    if (id === "am_michael" || id === "af_heart") {
      setOverride(id);
      studio.choose(null);
    } else studio.choose(id);
    if (dub) studio.configure({ mode: "dub", auto: false });
  };
  const content = (
    <View className="gap-3 p-4">
      {label(m(msg("Voice Studio")) + (name ? " · " + name : ""))}
      {onClose ? <Button label={m(msg("Close"))} onPress={onClose} /> : null}
      {label(m(msg("mini-2 via TruSphere · Private results expire in 7 days.")))}
      {error ? label(error) : null}
      {notice ? label(notice) : null}
      <Button
        label={m(msg("Refresh"))}
        disabled={busy || loading || !!edited}
        onPress={() => void studio.run({ op: "status" })}
      />
      {thread ? (
        <View className="flex-row flex-wrap gap-2">
          {voiceModes.map((id) => (
            <Button
              size="compact"
              key={id}
              label={m(voiceModeNames[id])}
              tone={form.mode === id ? "primary" : "secondary"}
              disabled={busy || recording || loading}
              onPress={() => void studio.mode(id)}
            />
          ))}
        </View>
      ) : null}
      {!thread || cloning || form.mode === "speak" || dub ? (
        <>
          <View className="flex-row flex-wrap gap-2">
            {status?.voices.map((v) => (
              <Button
                key={v}
                label={presetName(v)}
                disabled={busy || !!edited}
                tone={!studio.choice() && voice === v ? "primary" : "secondary"}
                onPress={() => {
                  if (thread) {
                    chooseVoice(v);
                  } else void studio.run({ op: "preferences", version: status.version, voice: v });
                }}
              />
            ))}
          </View>
          {thread && cloning ? (
            <View className="flex-row flex-wrap gap-2">
              {options.map((item) => (
                <Button
                  key={item.id}
                  label={m(msg("Preview")) + " · " + item.name}
                  size="compact"
                  disabled={busy || loading}
                  onPress={() =>
                    void studio.preview(
                      randomUUID(),
                      item.id,
                      script.trim().slice(0, 2000) ||
                        m(msg("Welcome to Voice Studio. Here is how I sound.")),
                    )
                  }
                />
              ))}
            </View>
          ) : null}
          {status?.profiles?.map((profile) => (
            <View key={profile.id} className="gap-2">
              <Button
                label={profile.name + " · " + engineName(profile.engine)}
                tone={studio.choice() === profile.id ? "primary" : "secondary"}
                disabled={busy || !!edited}
                onPress={() =>
                  thread
                    ? chooseVoice(profile.id)
                    : void studio.run({
                        op: "selectProfile",
                        id: profile.id,
                        version: status.version,
                      })
                }
              />
              {thread && status.designEngines?.length ? (
                <Button
                  label={m(msg("Refine"))}
                  tone="text"
                  disabled={busy || recording}
                  onPress={() => void studio.run({ op: "inspectProfile", id: profile.id })}
                />
              ) : null}
              {profile.live && thread ? (
                <Button
                  label={
                    status.selected === profile.id && status.tandem
                      ? m(msg("Disconnect Tandem"))
                      : m(msg("Use in Tandem"))
                  }
                  disabled={busy}
                  onPress={() =>
                    status.selected === profile.id && status.tandem
                      ? void studio.run({ op: "tandem", enabled: false })
                      : void studio.enableTandem(profile.id)
                  }
                />
              ) : null}
              {!thread || cloning ? (
                <Button
                  label={m(msg("Delete reference"))}
                  tone="danger"
                  disabled={busy}
                  onPress={() =>
                    void perform(async () => {
                      if (
                        await confirmProfile(
                          m(msg("Delete reference")),
                          m(msg("Delete this reference and cancel its pending clones?")),
                          true,
                        )
                      )
                        await studio.run({ op: "revoke", id: profile.id });
                    })
                  }
                />
              ) : null}
            </View>
          ))}
        </>
      ) : null}
      {!thread ? (
        <>
          <Button
            label={
              status?.tandem || !status
                ? m(msg("Disconnect Tandem"))
                : m(msg("Use default voice for Tandem"))
            }
            disabled={busy || !!(status && !status.live && !status.tandem)}
            onPress={() => void studio.run({ op: "tandem", enabled: !!status && !status.tandem })}
          />
          {label(m(msg("Tandem sends reply text to mini-2. Live audio is never saved.")))}
          {!status?.selected && draft && draft.voice === status?.voice ? (
            <View key={draft.voice + ":" + draft.version} className="gap-3">
              {label(m(msg("Voice description")))}
              <TextInput
                accessibilityLabel={m(msg("Voice description"))}
                className="rounded-xl bg-subtle p-3 text-foreground"
                multiline={true}
                maxLength={16384}
                editable={!busy}
                value={draft.description}
                onChangeText={(value) => studio.editBrief("description", value)}
              />
              {label(m(msg("Language")))}
              <TextInput
                accessibilityLabel={m(msg("Language"))}
                className="rounded-xl bg-subtle p-3 text-foreground"
                multiline={false}
                maxLength={256}
                editable={!busy}
                value={draft.language}
                onChangeText={(value) => studio.editBrief("language", value)}
              />
              {label(m(msg("Accent")))}
              <TextInput
                accessibilityLabel={m(msg("Accent"))}
                className="rounded-xl bg-subtle p-3 text-foreground"
                multiline={false}
                maxLength={1024}
                editable={!busy}
                value={draft.accent}
                onChangeText={(value) => studio.editBrief("accent", value)}
              />

              {label(
                m(
                  msg(
                    "Design starts from these private notes. Saving them leaves preset speech and Tandem unchanged. Clear all fields and save to erase them.",
                  ),
                ),
              )}
              <Button
                label={m(msg("Save description"))}
                disabled={!edited || busy}
                onPress={() => void studio.run({ ...draft, op: "saveBrief" })}
              />
            </View>
          ) : null}
        </>
      ) : voice ? (
        <>
          {form.mode === "speak" ? (
            <>
              <View className="flex-row flex-wrap gap-2">
                {[0.75, 1, 1.25, 1.5, 2].map((speed) => (
                  <Button
                    size="compact"
                    key={speed}
                    label={speed + "×"}
                    tone={form.speed === speed ? "primary" : "secondary"}
                    onPress={() => studio.configure({ speed })}
                  />
                ))}
              </View>
              <View className="flex-row flex-wrap gap-2">
                {(["natural", "soft", "bright"] as const).map((style) => (
                  <Button
                    size="compact"
                    key={style}
                    label={style}
                    tone={form.style === style ? "primary" : "secondary"}
                    onPress={() => studio.configure({ style })}
                  />
                ))}
              </View>
            </>
          ) : null}
          {form.mode === "script" ? (
            <>
              {label(m(msg("Pause between lines (ms)")))}
              {field(String(form.pauseMs), (value) => {
                if (Number.isInteger(Number(value)) && Number(value) >= 0)
                  studio.configure({ pauseMs: Number(value) });
              })}
              {form.lines.map((line, i) => (
                <View key={line.id} className="gap-2 rounded-xl bg-subtle p-3">
                  {label(m(msg("Chapter")))}
                  {field(line.chapter, (chapter) => studio.changeLine(i, { chapter }))}
                  {label(m(msg("Speaker")))}
                  {field(line.speaker, (speaker) => studio.changeLine(i, { speaker }))}
                  <View className="flex-row flex-wrap gap-2">
                    {options.map((o) => (
                      <Button
                        size="compact"
                        key={o.id}
                        tone={o.id === line.voice ? "primary" : "secondary"}
                        label={o.name}
                        onPress={() => studio.changeLine(i, { voice: o.id })}
                      />
                    ))}
                  </View>
                  {label(m(msg("Dialogue")))}
                  {field(line.text, (text) => studio.changeLine(i, { text }))}
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      size="compact"
                      label={m(msg("Up"))}
                      disabled={i === 0}
                      onPress={() => studio.moveLine(i, -1)}
                    />
                    <Button
                      size="compact"
                      label={m(msg("Down"))}
                      disabled={i === form.lines.length - 1}
                      onPress={() => studio.moveLine(i, 1)}
                    />
                    <Button
                      size="compact"
                      label={m(msg("Remove"))}
                      onPress={() => studio.moveLine(i, 0)}
                    />
                    <Button
                      size="compact"
                      label={m(msg("Preview"))}
                      disabled={busy || !line.text.trim()}
                      onPress={() => void studio.render(randomUUID(), i)}
                    />
                  </View>
                </View>
              ))}
              <Button
                label={m(msg("Add line"))}
                onPress={() => studio.addLine(studio.choice() ?? voice)}
              />
              <Button
                tone="primary"
                label={m(msg("Render master"))}
                disabled={
                  busy ||
                  !form.lines.length ||
                  form.lines.some((line) => !line.text.trim() || line.text.length > 2000)
                }
                onPress={() => void studio.render(randomUUID())}
              />
            </>
          ) : null}
          {cleanup ? (
            <View className="flex-row flex-wrap gap-2">
              {(["enhance", "denoise", "vocals", "four"] as const).map((process) => (
                <Button
                  size="compact"
                  key={process}
                  label={
                    {
                      enhance: m(msg("Enhance")),
                      denoise: m(msg("Denoise")),
                      vocals: m(msg("Vocals")),
                      four: m(msg("Four stems")),
                    }[process]
                  }
                  disabled={
                    (process === "vocals" || process === "four") && !features.includes("demucs")
                  }
                  tone={form.process === process ? "primary" : "secondary"}
                  onPress={() => studio.configure({ process })}
                />
              ))}
            </View>
          ) : null}
          {dub ? (
            <>
              {label(m(msg("Target language")))}
              {field(form.target, (target) => studio.configure({ target, segments: [] }))}
              {status?.cloneEngines?.includes("qwenBase") ? (
                <Button
                  label={m(msg("Auto-clone speaker"))}
                  tone={form.auto ? "primary" : "secondary"}
                  onPress={() => studio.configure({ auto: !form.auto })}
                />
              ) : null}
              {form.segments.map((cue, i) => (
                <View key={cue.start + "-" + cue.end} className="gap-2 rounded-xl bg-subtle p-3">
                  {label(voiceTime(cue.start) + " – " + voiceTime(cue.end))}
                  {field(cue.text, (text) => studio.editCue(i, text))}
                </View>
              ))}
            </>
          ) : null}
          {form.mode === "transcribe" && features.includes("parakeet") ? (
            <View className="flex-row flex-wrap gap-2">
              {(["whisper", "parakeet"] as const).map((asr) => (
                <Button
                  size="compact"
                  key={asr}
                  label={asr}
                  tone={form.asr === asr ? "primary" : "secondary"}
                  onPress={() => studio.configure({ asr })}
                />
              ))}
            </View>
          ) : null}
          {form.mode === "history" ? (
            <View className="flex-row flex-wrap gap-2">
              {["", ...new Set(jobs.flatMap((j) => [j.kind, j.state]))].map((filter) => (
                <Button
                  size="compact"
                  key={filter}
                  label={filter || m(msg("All takes"))}
                  tone={form.filter === filter ? "primary" : "secondary"}
                  onPress={() => studio.configure({ filter })}
                />
              ))}
            </View>
          ) : null}
          {designing
            ? status?.designEngines?.map((engine) => (
                <Button
                  key={engine}
                  label={engineName(engine)}
                  tone={studio.engine() === engine ? "primary" : "secondary"}
                  onPress={() => studio.configure({ engine })}
                />
              ))
            : null}
          {designing || cloning ? (
            <>
              {designField("description", m(msg("Voice description")))}
              {designing ? designField("refinement", m(msg("Refinement"))) : null}
              {designField("language", m(msg("Language")))}
              {designField("accent", m(msg("Accent")))}
              {designing ? (
                <View className="flex-row gap-2">
                  {([2, 3, 4] as const).map((takes) => (
                    <Button
                      key={takes}
                      label={String(takes) + " " + m(msg("takes"))}
                      tone={takes === form.takes ? "primary" : "secondary"}
                      onPress={() => studio.configure({ takes })}
                    />
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
          {designing || form.mode === "speak" ? (
            <>
              {label(m(msg("Speech script")))}
              {field(script, setScript)}
              {label(
                script.length +
                  " / 2000 · " +
                  stats.words +
                  " " +
                  m(msg("words")) +
                  " · " +
                  voiceTime(stats.seconds),
              )}
              <Button
                label={designing ? m(msg("Generate takes")) : m(msg("Generate speech"))}
                disabled={busy || loading || !script.trim() || script.length > 2000}
                onPress={() => void studio.submit(randomUUID(), script, voice)}
              />
            </>
          ) : null}
          {(designing || cloning) && status?.cloneEngines?.length ? (
            <>
              {label(
                m(
                  msg(
                    "Use a clip up to 30 seconds long. Locked voices stay private until you delete them.",
                  ),
                ),
              )}
              {designField("name", m(msg("Voice name")))}
              {status.cloneEngines.map((cloneEngine) => (
                <Button
                  key={cloneEngine}
                  label={engineName(cloneEngine)}
                  tone={studio.cloneEngine() === cloneEngine ? "primary" : "secondary"}
                  onPress={() => studio.configure({ cloneEngine })}
                />
              ))}
              {cloning ? (
                <>
                  {designField("transcript", m(msg("Reference transcript")))}
                  {attachments.map((file) => (
                    <Button
                      key={file.id}
                      label={m(msg("Lock attachment")) + " · " + file.name}
                      disabled={!canLock || !form.transcript.trim()}
                      onPress={() => void perform(() => lock({ attachment: file.id }))}
                    />
                  ))}
                </>
              ) : null}
            </>
          ) : null}
          {cloning || form.mode === "transcribe" || cleanup || dub ? (
            <>
              {label(m(msg("Audio or video · 25 MB · 10 minutes")))}
              {recording ? label("▰".repeat(level) + "▱".repeat(12 - level)) : null}
              {cleanup || dub ? (
                <View className="flex-row flex-wrap gap-2">
                  {jobs
                    .filter((j) => audioJob(j) && j.state === "succeeded")
                    .map((j) => (
                      <Button
                        size="compact"
                        key={j.id}
                        label={j.kind + " · " + new Date(j.created * 1000).toLocaleTimeString()}
                        onPress={() =>
                          void perform(async () =>
                            reviewAudio(await studio.download(j), "take.wav"),
                          )
                        }
                      />
                    ))}
                </View>
              ) : null}
              <Button
                label={m(msg("Choose audio or video"))}
                disabled={recording || loading}
                onPress={() => void perform(pick)}
              />
              <Button
                label={recording ? m(msg("Stop recording")) : m(msg("Record"))}
                disabled={loading}
                onPress={() => void perform(record)}
              />
              {source && !recording ? (
                <>
                  {play(source.audio.uri)}
                  {dub ? (
                    <Button
                      label={m(msg("Transcribe & translate"))}
                      disabled={busy || loading || !features.includes("translate")}
                      onPress={() =>
                        void perform(() =>
                          studio.upload(randomUUID(), source.bytes, studio.workflow(voice, true)),
                        )
                      }
                    />
                  ) : null}
                  <Button
                    label={
                      cloning
                        ? m(msg("Lock as reference"))
                        : dub
                          ? m(msg("Render dub"))
                          : cleanup
                            ? m(msg("Process audio"))
                            : m(msg("Transcribe"))
                    }
                    disabled={
                      busy ||
                      loading ||
                      (dub && !form.segments.length) ||
                      (cloning && (!canLock || !form.transcript.trim()))
                    }
                    onPress={() =>
                      void perform(async () => {
                        if (cloning) return lock({ bytes: source.bytes });
                        const auto = dub && form.auto;
                        if (
                          auto &&
                          !(await confirmProfile(
                            m(msg("Auto-clone speaker")),
                            m(msg("I have permission to clone the speakers in this recording.")),
                          ))
                        )
                          return;
                        await studio.upload(
                          randomUUID(),
                          source.bytes,
                          studio.workflow(voice, false, auto),
                        );
                      })
                    }
                  />
                  <Button
                    label={m(msg("Discard"))}
                    disabled={loading}
                    onPress={() => {
                      studio.replaceSource();
                      setSource(undefined);
                    }}
                  />
                </>
              ) : null}
            </>
          ) : null}
          {label(m(msg("Jobs & history")))}
          {studio.visibleJobs().map((job) => (
            <View key={job.id} className="gap-3 p-4">
              {label(
                (job.take ? m(msg("Take")) + " " + job.take + " · " : "") +
                  (job.engine
                    ? engineName(job.engine)
                    : job.voice
                      ? presetName(job.voice)
                      : job.kind) +
                  (job.seed != null ? " · " + m(msg("Seed")) + " " + job.seed : "") +
                  " · " +
                  job.state +
                  " · " +
                  new Date(job.created * 1000).toLocaleString(),
              )}
              {job.state === "succeeded" ? (
                <Button
                  label={
                    job.kind === "translation"
                      ? m(msg("Edit translation"))
                      : job.kind === "separateStems"
                        ? m(msg("Vocals"))
                        : m(msg("Review"))
                  }
                  disabled={loading}
                  onPress={() => void perform(() => open(job))}
                />
              ) : null}
              {job.state === "succeeded" && audioJob(job) ? (
                <Button
                  label={m(msg("Use for cleanup"))}
                  disabled={loading}
                  onPress={() =>
                    void perform(async () => {
                      await reviewAudio(await studio.download(job), "take.wav");
                      await studio.mode("cleanup");
                    })
                  }
                />
              ) : null}
              {job.assets
                ?.filter((a) => a.name !== "manifest")
                .map((a) => (
                  <Button
                    size="compact"
                    key={a.name}
                    label={a.name}
                    onPress={() => void perform(() => open(job, a.name))}
                  />
                ))}
              {studio.canRetry(job.id) && !isActiveVoiceJob(job) ? (
                <Button
                  size="compact"
                  label={m(msg("Retry"))}
                  onPress={() =>
                    void perform(() =>
                      studio.retry(
                        job.id,
                        randomUUID(),
                        source ? async () => source.bytes : undefined,
                      ),
                    )
                  }
                />
              ) : null}
              {designing && job.kind === "design" ? (
                <Button
                  size="compact"
                  label={m(msg("Refine from this"))}
                  onPress={() =>
                    void perform(async () => {
                      const v = await studio.refine(job);
                      if (v) setScript(v);
                    })
                  }
                />
              ) : null}
              {designing &&
              job.kind === "design" &&
              job.state === "succeeded" &&
              studio.cloneEngine() ? (
                <>
                  <Button
                    disabled={!canLock}
                    label={m(msg("Lock as reference"))}
                    onPress={() => void perform(() => lock({ take: job.id }))}
                  />
                  <Button
                    disabled={!canLock}
                    label={m(msg("Use in Tandem"))}
                    onPress={() => void perform(() => lock({ take: job.id }, true))}
                  />
                </>
              ) : null}
              {review?.job.id === job.id ? (
                <>
                  {review.audio ? (
                    <>
                      {play(review.audio.uri, review.peaks)}
                      <Button
                        label={m(msg("Export audio"))}
                        disabled={loading}
                        onPress={() => {
                          if (review.audio) void perform(review.audio.share);
                        }}
                      />
                    </>
                  ) : (
                    field(transcript, setTranscript)
                  )}
                  {timing.map((c) => (
                    <View key={c.start + "-" + c.end}>
                      {label(
                        [voiceTime(c.start), c.chapter, c.speaker, c.text]
                          .filter(Boolean)
                          .join(" · "),
                      )}
                    </View>
                  ))}
                  {!review.audio ? (
                    <View className="flex-row flex-wrap gap-2">
                      <Button
                        size="compact"
                        label={m(msg("Send to Speak"))}
                        onPress={() => {
                          setScript(transcript);
                          void studio.mode("speak");
                        }}
                      />
                      <Button
                        size="compact"
                        label={m(msg("Send to Dubbing"))}
                        onPress={() => studio.sendToDub(timing)}
                      />
                    </View>
                  ) : null}
                  <Button
                    label={added ? m(msg("Added to draft")) : m(msg("Add to draft"))}
                    disabled={added || loading}
                    onPress={() => void perform(() => insert(thread))}
                  />
                </>
              ) : null}
              <Button
                label={isActiveVoiceJob(job) ? m(msg("Cancel")) : m(msg("Delete"))}
                disabled={busy || loading}
                onPress={() =>
                  void perform(async () => {
                    const active = isActiveVoiceJob(job);
                    if (active || (await confirmDelete())) {
                      if (review?.job.id === job.id) setReview(undefined);
                      await studio.run({ op: active ? "cancel" : "delete", thread, id: job.id });
                    }
                  })
                }
              />
            </View>
          ))}
        </>
      ) : null}
    </View>
  );
  return thread ? (
    <ScrollView className="bg-screen" contentContainerStyle={{ paddingBottom: 40 }}>
      {content}
    </ScrollView>
  ) : (
    content
  );
}
