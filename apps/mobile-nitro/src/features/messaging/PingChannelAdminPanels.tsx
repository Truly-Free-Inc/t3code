import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingWebhookInput, PingWebhookResult } from "@t3tools/contracts/pingAdmin";
import type { TeamRelayChatChannel } from "@t3tools/contracts/teamRelayChat";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, copyText } from "../../ui/uikit.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast, useIsPingOrgAdmin, usePingFeature } from "./pingSidebarStorage.ts";

/**
 * Channel permissions (posting & mentionAll rules) and Archive / Restore controls
 * inside ConversationSettingsPanel (gated behind `channelAdmin`).
 */
export function PingChannelControlsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: TeamRelayChatChannel;
}) {
  const { environmentId, channel } = props;
  const m = useMessages();
  const theme = useTheme();
  const channelAdminOn = usePingFeature(environmentId, "channelAdmin");
  const slashCommandsOn = usePingFeature(environmentId, "slashCommands");
  const isOrgAdmin = useIsPingOrgAdmin(environmentId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (channel.kind !== "public" && channel.kind !== "private") return null;

  const showRules = channelAdminOn && channel.member && !channel.archived && channel.admin === true;
  const showArchive = (channelAdminOn || slashCommandsOn) && isOrgAdmin;
  if (!showRules && !showArchive) return null;

  const runRule = async (patch: {
    readonly posting?: "everyone" | "admins";
    readonly mentionAll?: "everyone" | "admins";
  }) => {
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "channelRules", groupId: channel.groupId, ...patch } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      setFailure(
        teamRelayFailure(squashAtomCommandFailure(result)) ??
          m(msg("Could not update channel permissions.")),
      );
    }
  };

  const toggleArchive = async () => {
    if (!channel.archived) {
      const confirmed = await confirmAlert({
        title: m(msg("Archive channel for everyone?")),
        message: m(
          msg(
            "History is kept, and nobody will be able to post. Restoring it later requires a relay that supports restoring channels.",
          ),
        ),
        confirmTitle: m(msg("Archive")),
        destructive: true,
      });
      if (!confirmed) return;
    }
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      {
        environmentId,
        input: {
          _tag: channel.archived ? "restoreChannel" : "archiveChannel",
          groupId: channel.groupId,
        },
      },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      setFailure(
        teamRelayFailure(squashAtomCommandFailure(result)) ??
          m(msg("Could not update channel status.")),
      );
    } else {
      showBriefToast(channel.archived ? m(msg("Channel restored")) : m(msg("Channel archived")));
    }
  };

  return (
    <View layout={{ gap: 12 }}>
      {showRules ? (
        <View layout={{ gap: 10 }}>
          <Text fontSize={12} fontWeight="semibold" color={theme.muted}>
            {m(msg("CHANNEL PERMISSIONS"))}
          </Text>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text fontSize={15} color={theme.foreground} layout={{ flex: 1 }} numberOfLines={0}>
              {m(msg("Only admins can post in the channel"))}
            </Text>
            <Switch
              accessibilityTitle={m(msg("Only admins can post in the channel"))}
              value={channel.posting === "admins"}
              disabled={busy}
              onChange={(checked) => void runRule({ posting: checked ? "admins" : "everyone" })}
            />
          </View>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text fontSize={15} color={theme.foreground} layout={{ flex: 1 }} numberOfLines={0}>
              {m(msg("Only admins can mention everyone"))}
            </Text>
            <Switch
              accessibilityTitle={m(msg("Only admins can mention everyone"))}
              value={channel.mentionAll === "admins"}
              disabled={busy}
              onChange={(checked) => void runRule({ mentionAll: checked ? "admins" : "everyone" })}
            />
          </View>
          <Text fontSize={12} color={theme.muted} numberOfLines={0}>
            {m(msg("Members can always reply in threads."))}
          </Text>
        </View>
      ) : null}

      {showArchive ? (
        <View layout={{ gap: 8 }}>
          <Button
            compact
            label={channel.archived ? m(msg("Restore channel")) : m(msg("Archive channel"))}
            disabled={busy}
            onPress={() => void toggleArchive()}
          />
        </View>
      ) : null}

      {failure ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {failure}
        </Text>
      ) : null}
    </View>
  );
}

/** Incoming webhooks management section inside ConversationSettingsPanel (flag `webhooks`). */
export function PingWebhooksSection(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly canCreate: boolean;
}) {
  const enabled = usePingFeature(props.environmentId, "webhooks");
  const allowed = useAtomValue(
    teamRelayEnvironment.pingWebhooks.permissionAtom(props.environmentId),
  );
  if (!enabled || !allowed) return null;
  return <PingWebhooksManager {...props} />;
}

function PingWebhooksManager(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly canCreate: boolean;
}) {
  const { environmentId, groupId, canCreate } = props;
  const m = useMessages();
  const theme = useTheme();
  const [result, setResult] = useState<PingWebhookResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (input: PingWebhookInput) => {
    setBusy(true);
    setFailure(null);
    const exit = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingWebhooks,
      { environmentId, input },
      { reportFailure: false },
    );
    setBusy(false);
    if (exit._tag === "Success") {
      setResult(exit.value);
    } else {
      setFailure(
        teamRelayFailure(squashAtomCommandFailure(exit)) ?? m(msg("Could not manage webhooks.")),
      );
    }
  };

  return (
    <View layout={{ gap: 8 }}>
      <Text fontSize={12} fontWeight="semibold" color={theme.muted}>
        {m(msg("INCOMING WEBHOOKS"))}
      </Text>
      {result === null ? (
        <Button
          compact
          label={m(msg("Manage incoming webhooks"))}
          disabled={busy}
          onPress={() => void act({ _tag: "list", groupId })}
        />
      ) : (
        <View layout={{ gap: 8 }}>
          <Text fontSize={13} color={theme.muted} numberOfLines={0}>
            {m(
              msg(
                "Other computers may have their own webhooks for this channel. Anyone with the URL can post to this channel through your account. This computer and its tunnel must be on.",
              ),
            )}
          </Text>
          {result.hookUrl ? (
            <View
              layout={{ gap: 6, padding: 10 }}
              style={{ background: theme.groupedCard, cornerRadius: 10 }}
            >
              <Text fontSize={12} fontWeight="semibold" color={theme.foreground} numberOfLines={0}>
                {m(msg("Copy this secret URL now. It won't be shown again."))}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                {result.hookUrl}
              </Text>
              <Button
                compact
                tone="primary"
                label={m(msg("Copy URL"))}
                onPress={() => {
                  if (result.hookUrl) {
                    copyText(result.hookUrl);
                    showBriefToast(m(msg("Link copied")));
                  }
                }}
              />
            </View>
          ) : null}
          {result.hooks.map((hook) => (
            <View
              key={hook.id}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                padding: 10,
                gap: 8,
              }}
              style={{ background: theme.groupedCard, cornerRadius: 10 }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {`${hook.id.slice(-8)} · ${new Date(hook.createdAt).toLocaleDateString()}`}
                </Text>
                <Text fontSize={12} color={theme.muted}>
                  {hook.lastUsed === null
                    ? m(msg("Never used"))
                    : m(msg`Last used ${{ time: new Date(hook.lastUsed).toLocaleString() }}`)}
                </Text>
              </View>
              <Button
                compact
                label={m(msg("Revoke"))}
                disabled={busy}
                onPress={() => void act({ _tag: "revoke", id: hook.id, groupId })}
              />
            </View>
          ))}
          <View layout={{ flexDirection: "row", gap: 8 }}>
            {canCreate ? (
              <Button
                compact
                tone="primary"
                label={m(msg("Create webhook"))}
                disabled={busy}
                onPress={() => void act({ _tag: "create", groupId })}
              />
            ) : null}
            <Button
              compact
              label={m(msg("Done"))}
              disabled={busy}
              onPress={() => {
                setResult(null);
                setFailure(null);
              }}
            />
          </View>
        </View>
      )}
      {failure ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {failure}
        </Text>
      ) : null}
    </View>
  );
}
