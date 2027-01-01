import { Workspace } from "./Workspace";

import { useAtomValue } from "@effect/atom-react";
import { engineName, presetName, voiceSession } from "@t3tools/client-runtime/state/voice-studio";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";

type Props = {
  environmentId: EnvironmentId;
  scope?: string;
  workspaceRoot?: string | null;
  threadRef?: ScopedThreadRef;
};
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

function Connected({
  environmentId,
  threadRef,
  base,
  scope,
  workspaceRoot,
}: Props & { base: string }) {
  const command = useAtomCommand(serverEnvironment.voiceStudio, { reportFailure: false });
  const [studio] = useState(() =>
    voiceSession(
      async (input) => {
        const result = await command({ environmentId, input });
        if (result._tag !== "Success") throw new Error(atomCommandFailureMessage(result));
        return result.value;
      },
      () => base,
      threadRef?.threadId ?? (scope ? "voice-window" : undefined),
    ),
  );
  return (
    <VoiceStudioView
      studio={studio}
      threadRef={threadRef}
      scope={scope}
      environmentId={environmentId}
      workspaceRoot={workspaceRoot}
    />
  );
}

export function VoiceStudioView({
  studio,
  threadRef,
  scope,
  environmentId,
  workspaceRoot,
}: {
  studio: ReturnType<typeof voiceSession>;
  threadRef: ScopedThreadRef | undefined;
  scope?: string | undefined;
  environmentId?: EnvironmentId | undefined;
  workspaceRoot?: string | null | undefined;
}) {
  const gt = useGT();
  const snapshot = useSyncExternalStore(studio.subscribe, studio.snapshot);
  const { status, busy, error, brief, edited } = snapshot;
  const draft = edited ?? brief;
  if (threadRef || scope)
    return (
      <Workspace
        studio={{ ...studio, snapshot: () => snapshot }}
        threadRef={threadRef}
        scope={scope}
        environmentId={environmentId ?? threadRef?.environmentId}
        workspaceRoot={workspaceRoot}
      />
    );
  const voice = status?.voice;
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
            <legend className="font-medium">{gt`Default voice`}</legend>
            <div className="flex flex-wrap gap-2">
              {status.voices.map((v) => (
                <Button
                  key={v}
                  aria-pressed={!studio.choice() && voice === v}
                  variant={!studio.choice() && voice === v ? "default" : "outline"}
                  disabled={busy || !!edited}
                  onClick={() => {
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
                      void studio.run({
                        op: "selectProfile",
                        id: profile.id,
                        version: status.version,
                      })
                    }
                  >
                    <span className="truncate">{profile.name}</span> · {engineName(profile.engine)}
                  </Button>
                  <div className="flex gap-1 flex-wrap">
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
                  </div>
                </div>
              ))}
            </div>
          ) : null}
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
                    onChange={(event) => studio.editBrief("description", event.currentTarget.value)}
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
        </>
      ) : error ? (
        <Button
          variant="outline"
          onClick={() => void studio.run({ op: "tandem", enabled: false })}
        >{gt`Disconnect Tandem`}</Button>
      ) : null}
    </div>
  );
}
