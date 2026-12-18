import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId, PersonalSlackAction, PersonalSlackStatus } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ensureLocalApi } from "~/localApi";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { ConfirmActionButton } from "./teamRelayCommon";

export function IntegrationsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      <SettingsSection id="slack" title={gt`Slack`}>
        {environment?.connection.phase === "connected" ? (
          <SlackConnection
            key={environment.environmentId}
            environmentId={environment.environmentId}
          />
        ) : (
          <SettingsRow title={gt`Connect to an environment first`} />
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function SlackConnection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const allowed = useAtomValue(teamRelayEnvironment.personalSlack.permissionAtom(environmentId));
  const execute = useAtomCommand(teamRelayEnvironment.personalSlack, { reportFailure: false });
  const [status, setStatus] = useState<typeof PersonalSlackStatus.Type | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const run = (action: PersonalSlackAction["action"]) => {
    if (!allowed || pending.current) return;
    pending.current = true;
    void execute({ environmentId, input: { action } })
      .then(async (result) => {
        setError(null);
        if (result._tag !== "Success") {
          setLink(null);
          setStatus(null);
          setError(
            teamRelayFailure(squashAtomCommandFailure(result)) ?? gt`Couldn't check Slack access.`,
          );
          return;
        }
        if ("authorizeUrl" in result.value) {
          const url = URL.parse(result.value.authorizeUrl);
          if (url?.protocol !== "https:" || url.username || url.password) {
            setError(gt`Couldn't check Slack access.`);
            return;
          }
          // A popup or link preview can consume a single-use OAuth ticket before the user arrives.
          if (!window.desktopBridge) {
            window.location.assign(url.href);
            return;
          }
          try {
            await ensureLocalApi().shell.openExternal(url.href);
            setWaiting(true);
          } catch {
            setLink(url.href);
          }
        } else {
          setStatus(result.value);
          if (result.value.connected || action === "disconnect") {
            setLink(null);
            setWaiting(false);
          }
        }
      })
      .finally(() => {
        pending.current = false;
        setBusy(false);
      });
  };
  const act = (action: PersonalSlackAction["action"]) => {
    if (pending.current) return;
    if (action !== "status") setLink(null);
    setBusy(true);
    run(action);
  };
  const refresh = useEffectEvent(() => run("status"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Slack authorization completes outside the app, so recheck on return.
  useEffect(() => {
    if (!allowed) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [allowed]);
  return (
    <SettingsRow
      serverScoped
      title={gt`Personal direct messages`}
      description={gt`Allow your personal bots to read your one-to-one Slack conversations.`}
      status={
        <div role="status">
          {!allowed ? (
            gt`You need permission to manage this environment's settings.`
          ) : error ? (
            <>
              {error}{" "}
              <Link to="/settings/messaging" className="underline">
                <T>Messaging settings</T>
              </Link>
            </>
          ) : status?.connected ? (
            status.slackUserId && status.slackTeamId ? (
              gt`Connected as ${status.slackUserId} in ${status.slackTeamId}`
            ) : (
              gt`Connected`
            )
          ) : link ? (
            <div className="flex flex-wrap items-center gap-3">
              <a className="underline" href={link} target="_self" rel="noreferrer">
                <T>Open in browser</T>
              </a>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(link).catch(() => {
                    setError(gt`Couldn't open the browser. Allow pop-ups and try again.`);
                  });
                }}
              >
                <T>Copy link</T>
              </Button>
            </div>
          ) : waiting ? (
            gt`Finish connecting in your browser, then refresh.`
          ) : status ? (
            gt`Not connected`
          ) : (
            gt`Checking Slack access…`
          )}
        </div>
      }
    >
      {allowed && (
        <div className="flex items-center gap-2">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => act("status")}>
            <T>Refresh</T>
          </Button>
          {status?.connected ? (
            <ConfirmActionButton
              label={gt`Disconnect`}
              title={gt`Disconnect Slack?`}
              description={gt`Your bots will lose access to your personal Slack messages.`}
              disabled={busy}
              onConfirm={() => act("disconnect")}
            />
          ) : (
            status && (
              <Button size="xs" disabled={busy} onClick={() => act("connect")}>
                <T>Connect Slack</T>
              </Button>
            )
          )}
        </div>
      )}
    </SettingsRow>
  );
}
