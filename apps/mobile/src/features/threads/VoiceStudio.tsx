import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VoicePreset, VoiceJob } from "@t3tools/contracts/voiceStudio";
import {
  engineName,
  voiceSession,
  isActiveVoiceJob,
  presetName,
} from "@t3tools/client-runtime/state/voice-studio";
import { runAtomCommand, atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react-native";
import { useMessages } from "gt-react-native";
import { View, ScrollView, TextInput, Alert } from "react-native";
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
type Preview = { uri: string; dispose: () => void };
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
  const [studio] = useState(() =>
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
  const { status, jobs, busy, error, brief, edited, form, attachments, formRevision } =
    useSyncExternalStore(studio.subscribe, studio.snapshot);
  const draft = edited ?? brief;
  const [script, setScript] = useState("");
  const [transcript, setTranscript] = useState("");
  const [override, setOverride] = useState<VoicePreset>();
  const [recording, setRecording] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [added, setAdded] = useState(false);
  const [review, setReview] = useState<{ job: VoiceJob; audio?: Preview }>();
  const [source, setSource] = useState<{ bytes: ArrayBuffer; audio: Preview }>();
  const alive = useRef(true);
  const voice = override ?? status?.voice;
  const mic = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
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
    const result = await getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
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
  const play = (uri: string) => (
    <AudioFilePreview uri={uri} environmentId={environmentId} onRetry={() => {}} />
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
    setSource({ bytes, audio });
  }
  async function open(job: VoiceJob) {
    const bytes = await studio.download(job);
    setAdded(false);
    if (job.kind !== "transcribe") {
      const audio = await preview(bytes, "speech.wav");
      if (!alive.current) {
        audio.dispose();
        return;
      }
      setReview({ job, audio });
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
      await studio.lock(randomUUID(), input);
      if ("bytes" in input) setSource(undefined);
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
      {status?.voices.map((v) => (
        <Button
          key={v}
          label={presetName(v)}
          disabled={busy || !!edited}
          tone={!studio.choice() && voice === v ? "primary" : "secondary"}
          onPress={() => {
            if (thread) {
              studio.choose(null);
              setOverride(v);
            } else void studio.run({ op: "preferences", version: status.version, voice: v });
          }}
        />
      ))}
      {status?.profiles?.map((profile) => (
        <View key={profile.id} className="gap-2">
          <Button
            label={profile.name + " · " + engineName(profile.engine)}
            tone={studio.choice() === profile.id ? "primary" : "secondary"}
            disabled={busy || !!edited}
            onPress={() =>
              thread
                ? studio.choose(profile.id)
                : void studio.run({ op: "selectProfile", id: profile.id, version: status.version })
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
          {!thread ? (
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
          {status?.designEngines?.length || status?.cloneEngines?.length ? (
            <View className="flex-row gap-2">
              <Button
                label={m(msg("Speak"))}
                tone={form.mode === "speak" ? "primary" : "secondary"}
                disabled={busy || recording}
                onPress={() => void studio.mode("speak")}
              />
              {status.designEngines?.length ? (
                <Button
                  label={m(msg("Design"))}
                  tone={designing ? "primary" : "secondary"}
                  disabled={busy || recording}
                  onPress={() => void studio.mode("design")}
                />
              ) : null}
              {status.cloneEngines?.length ? (
                <Button
                  label={m(msg("Clone"))}
                  tone={cloning ? "primary" : "secondary"}
                  disabled={busy || recording}
                  onPress={() => void studio.mode("clone")}
                />
              ) : null}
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
                  {([2, 3] as const).map((takes) => (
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
          {!cloning ? (
            <>
              {label(m(msg("Speech script")))}
              {field(script, setScript)}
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
          {!designing ? (
            <>
              {label(m(msg("WAV, M4A or WebM · 25 MB · 10 minutes")))}
              <Button
                label={m(msg("Choose audio"))}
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
                  <Button
                    label={cloning ? m(msg("Lock as reference")) : m(msg("Transcribe"))}
                    disabled={loading || (cloning && (!canLock || !form.transcript.trim()))}
                    onPress={() =>
                      void perform(async () => {
                        if (cloning) return lock({ bytes: source.bytes });
                        await studio.upload(randomUUID(), source.bytes);
                        setSource(undefined);
                      })
                    }
                  />
                  <Button
                    label={m(msg("Discard"))}
                    disabled={loading}
                    onPress={() => setSource(undefined)}
                  />
                </>
              ) : null}
            </>
          ) : null}
          {label(m(msg("Jobs & history")))}
          {jobs.map((job) => (
            <View key={job.id} className="gap-3 p-4">
              {label(
                (job.take ? m(msg("Take")) + " " + job.take + " · " : "") +
                  (job.engine
                    ? engineName(job.engine)
                    : job.voice
                      ? presetName(job.voice)
                      : m(msg("Transcript"))) +
                  " · " +
                  job.state +
                  " · " +
                  new Date(job.created * 1000).toLocaleString(),
              )}
              {job.state === "succeeded" ? (
                <Button
                  label={m(msg("Review"))}
                  disabled={loading}
                  onPress={() => void perform(() => open(job))}
                />
              ) : null}
              {designing &&
              job.kind === "design" &&
              job.state === "succeeded" &&
              studio.cloneEngine() ? (
                <Button
                  disabled={!canLock}
                  label={m(msg("Lock as reference"))}
                  onPress={() => void perform(() => lock({ take: job.id }))}
                />
              ) : null}
              {review?.job.id === job.id ? (
                <>
                  {review.audio ? play(review.audio.uri) : field(transcript, setTranscript)}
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
