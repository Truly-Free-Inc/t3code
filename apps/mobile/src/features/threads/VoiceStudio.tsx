import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VoicePreset, VoiceJob } from "@t3tools/contracts/voiceStudio";
import {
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
  const { status, jobs, busy, error, brief, edited } = useSyncExternalStore(
    studio.subscribe,
    studio.snapshot,
  );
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
    if (job.kind === "generate") {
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
          tone={voice === v ? "primary" : "secondary"}
          onPress={() =>
            thread
              ? setOverride(v)
              : void studio.run({ op: "preferences", version: status.version, voice: v })
          }
        />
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
          {draft && draft.voice === status?.voice ? (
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
                    "Private notes for future voice design. Saving them leaves preset speech and Tandem unchanged. Clear all fields and save to erase them.",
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
          {label(m(msg("Speech script")))}
          {field("", setScript)}
          <Button
            label={m(msg("Generate speech"))}
            disabled={busy || loading || !script.trim() || script.length > 2000}
            onPress={() =>
              void studio.run({ op: "generate", key: randomUUID(), thread, text: script, voice })
            }
          />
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
                label={m(msg("Transcribe"))}
                disabled={loading}
                onPress={() =>
                  void perform(async () => {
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
          {label(m(msg("Jobs & history")))}
          {jobs.map((job) => (
            <View key={job.id} className="gap-3 p-4">
              {label(
                (job.voice ? presetName(job.voice) : m(msg("Transcript"))) +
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
