import { useAtomValue } from "@effect/atom-react";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, TeamRelayStatus } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, msg } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentQuery } from "../../state/query";
import { teamRelayEnvironment } from "../../state/teamRelay";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { FailureNote, ROLE_LABELS, useTeamRelayAdmin } from "./teamRelayCommon";
import { GoogleSignInButton, googleSignInSupported } from "./TeamRelayGoogleSignIn";

/**
 * Team Relay (Labs) for the selected environment: the relay URL, this server's key and who it
 * belongs to. People, bots, org admin and compliance are in Comms.
 */
export function TeamRelaySettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const environmentId =
    environment?.connection.phase === "connected" ? environment.environmentId : null;
  if (environmentId === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="team-relay" title={gt`Team Relay`}>
          <SettingsRow title={gt`Connect to an environment first`} />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  if (!settings.teamRelayEnabled) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="team-relay" title={gt`Team Relay`}>
          <SettingsRow
            title={gt`Team Relay is off for this environment`}
            description={gt`Turn it on in Settings → Labs.`}
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <ConnectionSection key={environmentId} environmentId={environmentId} />
    </SettingsPageContainer>
  );
}

function ConnectionSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [url, setUrl] = useState(settings.teamRelayUrl);
  const status = useEnvironmentQuery(
    teamRelayEnvironment.status({ environmentId, input: {} }),
    messages,
  );
  const canEdit = useAtomValue(teamRelayEnvironment.rotateKey.permissionAtom(environmentId));
  const rotate = useAtomCommand(teamRelayEnvironment.rotateKey, { label: "rotate Team Relay key" });
  const [failure, setFailure] = useState<string | null>(null);
  const trimmed = url.trim();
  const urlValid = trimmed === "" || /^wss?:\/\/[^\s]+$/.test(trimmed);

  const appliedUrl = useRef(settings.teamRelayUrl);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the status comes from the server, which reads the relay URL setting; re-read it once the saved URL reaches the server
  useEffect(() => {
    if (appliedUrl.current === settings.teamRelayUrl) return;
    appliedUrl.current = settings.teamRelayUrl;
    status.refresh();
  }, [settings.teamRelayUrl, status]);

  const saveUrl = () => {
    if (!urlValid) return;
    updateSettings({ teamRelayUrl: trimmed });
  };
  const rotateKey = async () => {
    setFailure(null);
    const result = await rotate({ environmentId, input: {} });
    if (result._tag !== "Success")
      setFailure(teamRelayFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
  };

  const current = status.data;
  return (
    <>
      <SettingsSection id={searchableSetting("team-relay").id} title={gt`Team Relay`}>
        <SettingsRow
          serverScoped
          settingKeys={["teamRelayUrl"]}
          title={gt`Relay URL`}
          description={gt`The wss:// address of your org's Team Relay.`}
          control={
            <div className="flex items-center gap-2">
              <Input
                aria-label={gt`Relay URL`}
                className="w-72"
                placeholder="wss://relay.example.com"
                value={url}
                onChange={(event) => setUrl(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") saveUrl();
                }}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!urlValid || trimmed === settings.teamRelayUrl}
                onClick={saveUrl}
              >
                <T>Save</T>
              </Button>
            </div>
          }
        >
          {urlValid ? null : (
            <p className="px-4 pb-3 text-destructive text-xs">{gt`Use a wss:// or ws:// address.`}</p>
          )}
        </SettingsRow>
        <GoogleClientIdRow />
        {current === null && status.isPending ? (
          <div className="grid gap-3 px-4 py-3">
            <Skeleton className="h-4 w-40" />
          </div>
        ) : current === null ? (
          <SettingsRow
            title={gt`Could not read the Team Relay status`}
            description={status.error}
            control={
              <Button size="xs" variant="outline" onClick={status.refresh}>
                <T>Retry</T>
              </Button>
            }
          />
        ) : (
          <>
            <StatusRows
              status={current}
              canEdit={canEdit}
              onRotate={rotateKey}
              onCheckAgain={status.refresh}
              failure={failure}
            />
            {current.state === "unbound" ? (
              <BindWithGoogleRow environmentId={environmentId} status={current} />
            ) : null}
          </>
        )}
      </SettingsSection>
      {current?.state === "connected" ? <CommsLinkSection /> : null}
    </>
  );
}

function GoogleClientIdRow() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [clientId, setClientId] = useState(settings.teamRelayGoogleClientId);
  const trimmed = clientId.trim();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["teamRelayGoogleClientId"]}
      title={gt`Google client ID`}
      description={gt`The OAuth web client your relay accepts. Leave empty to hide Google sign-in.`}
      control={
        <div className="flex items-center gap-2">
          <Input
            aria-label={gt`Google client ID`}
            className="w-72"
            placeholder="1234-abc.apps.googleusercontent.com"
            value={clientId}
            onChange={(event) => setClientId(event.currentTarget.value)}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={trimmed === settings.teamRelayGoogleClientId}
            onClick={() => updateSettings({ teamRelayGoogleClientId: trimmed })}
          >
            <T>Save</T>
          </Button>
        </div>
      }
    />
  );
}

/** Binds this server's key to the person who signs in, with the key's bind nonce. */
function BindWithGoogleRow({
  environmentId,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: TeamRelayStatus;
}) {
  const gt = useGT();
  const settings = useScopedSettings();
  const admin = useTeamRelayAdmin(environmentId);
  const clientId = settings.teamRelayGoogleClientId;
  const nonce = status.googleNonces?.bind;
  if (clientId === "" || !nonce) return null;
  const bind = (idToken: string) => void admin.act({ _tag: "bindGoogle", idToken });
  return (
    <SettingsRow
      title={gt`Sign in with Google`}
      description={
        googleSignInSupported()
          ? gt`Binds this server's key to your relay account. Use your work Google account.`
          : gt`Google sign-in works in a browser. Open this server in T3 Code on the web and sign in there; the key is the same.`
      }
      control={
        googleSignInSupported() && !admin.busy ? (
          <GoogleSignInButton clientId={clientId} nonce={nonce} onToken={bind} />
        ) : null
      }
    >
      <FailureNote failure={admin.failure} />
    </SettingsRow>
  );
}

function StatusRows({
  status,
  canEdit,
  onRotate,
  onCheckAgain,
  failure,
}: {
  readonly status: TeamRelayStatus;
  readonly canEdit: boolean;
  readonly onRotate: () => void;
  readonly onCheckAgain: () => void;
  readonly failure: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (status.state === "not-configured") {
    return (
      <SettingsRow
        title={gt`Not connected`}
        description={gt`Enter the relay URL to create this server's key.`}
      />
    );
  }
  const badge =
    status.state === "connected" ? (
      <Badge variant="success">
        <T>Connected</T>
      </Badge>
    ) : status.state === "unbound" ? (
      <Badge variant="warning">
        <T>Waiting for an admin</T>
      </Badge>
    ) : (
      <Badge variant="destructive">
        <T>Unreachable</T>
      </Badge>
    );
  const description =
    status.state === "connected" && status.identity
      ? gt`Signed in as ${{ name: status.identity.displayName }} (${{ email: status.identity.email }}) · ${{ role: messages(ROLE_LABELS[status.identity.orgRole]) }}`
      : status.state === "unbound"
        ? gt`The relay doesn't know this key yet. Ask a relay Admin to add it to your account.`
        : (status.detail ?? gt`The relay couldn't be reached.`);
  return (
    <>
      <SettingsRow
        title={gt`Status`}
        status={badge}
        description={description}
        control={
          status.state === "connected" ? undefined : (
            <Button size="xs" variant="outline" onClick={onCheckAgain}>
              <T>Check again</T>
            </Button>
          )
        }
      />
      {status.pubkey ? (
        <SettingsRow
          title={gt`This server's key`}
          description={<code className="break-all text-xs">{status.pubkey}</code>}
          control={
            <div className="flex items-center gap-2">
              <CopyKeyButton pubkey={status.pubkey} />
              <Button size="xs" variant="outline" disabled={!canEdit} onClick={onRotate}>
                <T>Replace key</T>
              </Button>
            </div>
          }
        >
          {failure ? <p className="px-4 pb-3 text-destructive text-xs">{failure}</p> : null}
        </SettingsRow>
      ) : null}
    </>
  );
}

function CopyKeyButton({ pubkey }: { readonly pubkey: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "Team Relay key",
      unavailableMessage: msg("Clipboard API is unavailable while copying the key."),
      failureMessage: msg("Failed to copy the key to the clipboard."),
    },
  });
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`Copy key`}
      onClick={() => copyToClipboard(pubkey, undefined)}
    >
      {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
    </Button>
  );
}

/** People, bots, org admin and compliance live in Comms; Settings keeps the connection. */
function CommsLinkSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection id={searchableSetting("team-relay-comms").id} title={gt`Comms`}>
      <SettingsRow
        title={gt`People, bots and org admin`}
        description={gt`Manage people, roles, groups, bots, org settings and compliance in Comms.`}
        control={
          <Button size="xs" variant="outline" render={<Link to="/comms/chat" />}>
            <T>Open Comms</T>
          </Button>
        }
      />
    </SettingsSection>
  );
}
