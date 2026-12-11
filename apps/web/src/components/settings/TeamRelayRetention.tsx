import type {
  EnvironmentId,
  TeamRelayChannelKind,
  TeamRelayOrgRole,
  TeamRelayRetentionPolicy,
  TeamRelayRetentionScope,
} from "@t3tools/contracts";
import { T, useGT, useMessages, msg, plural, part } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { teamRelayEnvironment } from "../../state/teamRelay";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { channelLabel } from "./teamRelay.logic";
import { FailureNote, LoadFailedRow, useTeamRelayAdmin } from "./teamRelayCommon";

const SCOPE_LABELS = {
  org: msg("Whole org"),
  channel_kind: msg("Channel kind"),
  channel: msg("One channel"),
} as const satisfies Record<TeamRelayRetentionScope, unknown>;

const CHANNEL_KIND_LABELS = {
  public: msg("Public channels"),
  private: msg("Private channels"),
  dm: msg("Direct messages"),
  t3_thread: msg("Shared threads"),
} as const satisfies Record<TeamRelayChannelKind, unknown>;

const CHANNEL_KINDS: ReadonlyArray<TeamRelayChannelKind> = ["public", "private", "dm", "t3_thread"];
const SCOPES: ReadonlyArray<TeamRelayRetentionScope> = ["org", "channel_kind", "channel"];

/**
 * Retention for relay Admins to read and Super Admins to set. Messages are kept forever unless a
 * policy says otherwise; a policy for one channel needs the compliance directory for channel names.
 */
export function TeamRelayRetentionSection({
  environmentId,
  retention,
  myRole,
}: {
  readonly environmentId: EnvironmentId;
  readonly retention: ReadonlyArray<TeamRelayRetentionPolicy>;
  readonly myRole: TeamRelayOrgRole;
}) {
  const gt = useGT();
  const messages = useMessages();
  const admin = useTeamRelayAdmin(environmentId);
  const status = useEnvironmentQuery(teamRelayEnvironment.status({ environmentId, input: {} }));
  const [scope, setScope] = useState<TeamRelayRetentionScope>("org");
  const [target, setTarget] = useState("");
  const [keep, setKeep] = useState<"forever" | "days">("forever");
  const [days, setDays] = useState("");
  const [confirming, setConfirming] = useState(false);
  // Each directory read is audited, so it's read only once someone picks "One channel".
  const directory = useEnvironmentQuery(
    scope === "channel" || retention.some((policy) => policy.scope === "channel")
      ? status.data?.complianceSession
        ? teamRelayEnvironment.complianceDirectory({ environmentId, input: {} })
        : null
      : null,
  );
  const channels = directory.data?.channels ?? null;
  const keepDays = keep === "forever" ? null : Number(days);
  const daysValid = keepDays === null || (Number.isInteger(keepDays) && keepDays >= 1);
  const targetValid = scope === "org" || target.trim() !== "";
  // Without a compliance session, or if the directory can't be read, a channel is given by ID.
  const typedChannel = scope === "channel" && channels === null && !directory.isPending;
  const policyTarget = (policy: TeamRelayRetentionPolicy) =>
    policy.scope === "org"
      ? messages(SCOPE_LABELS.org)
      : policy.scope === "channel_kind" && policy.target in CHANNEL_KIND_LABELS
        ? messages(CHANNEL_KIND_LABELS[policy.target as TeamRelayChannelKind])
        : channelLabel(channels, policy.target, gt`Channel ${{ id: policy.target }}`);
  const orgPolicy = retention.find((policy) => policy.scope === "org");
  const save = async () => {
    if (!daysValid || !targetValid) return;
    const saved = await admin.act({
      _tag: "setRetention",
      scope,
      target: scope === "org" ? "" : target.trim(),
      keepDays,
    });
    if (saved) {
      setKeep("forever");
      setDays("");
    }
  };
  const keepLabel = (value: "forever" | "days") =>
    value === "forever" ? gt`Keep forever` : gt`Delete after…`;
  return (
    <SettingsSection id="team-relay-retention" title={gt`Retention`}>
      {orgPolicy ? null : (
        <SettingsRow
          title={messages(SCOPE_LABELS.org)}
          status={<Badge variant="success">{gt`Keep forever`}</Badge>}
          description={gt`The default. Messages are kept until a Super Admin sets a shorter policy.`}
        />
      )}
      {retention.map((policy) => (
        <SettingsRow
          key={`${policy.scope}:${policy.target}`}
          title={policyTarget(policy)}
          status={
            policy.keepDays === null ? <Badge variant="success">{gt`Keep forever`}</Badge> : null
          }
          description={
            policy.keepDays === null
              ? null
              : gt`Deleted after ${plural({ count: policy.keepDays }, { one: part`${{ count: policy.keepDays }} day`, other: part`${{ count: policy.keepDays }} days` })}, unless a legal hold covers it`
          }
        />
      ))}
      {myRole === "super_admin" ? (
        <SettingsRow
          title={gt`Set a policy`}
          description={gt`The most specific policy wins. Legal holds always keep what they cover.`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={scope}
                onValueChange={(value) => {
                  if (!value) return;
                  setScope(value as TeamRelayRetentionScope);
                  setTarget(value === "channel_kind" ? "public" : "");
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Applies to`}>
                  <SelectValue>{messages(SCOPE_LABELS[scope])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {SCOPES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {messages(SCOPE_LABELS[option])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {scope === "channel_kind" ? (
                <Select
                  value={target}
                  onValueChange={(value) => value && setTarget(value as string)}
                >
                  <SelectTrigger size="sm" aria-label={gt`Channel kind`}>
                    <SelectValue>
                      {target in CHANNEL_KIND_LABELS
                        ? messages(CHANNEL_KIND_LABELS[target as TeamRelayChannelKind])
                        : null}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {CHANNEL_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {messages(CHANNEL_KIND_LABELS[kind])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : typedChannel ? (
                <div className="w-full sm:w-72">
                  <Input
                    aria-label={gt`Channel ID`}
                    placeholder={gt`Channel ID`}
                    value={target}
                    onChange={(e) => setTarget(e.currentTarget.value)}
                  />
                </div>
              ) : scope === "channel" ? (
                <Select
                  value={target}
                  disabled={channels === null}
                  onValueChange={(value) => value && setTarget(value as string)}
                >
                  <SelectTrigger size="sm" aria-label={gt`Channel`}>
                    <SelectValue>
                      {target === "" ? gt`Pick a channel` : channelLabel(channels, target, "")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {(channels ?? []).map((channel) => (
                      <SelectItem key={channel.id} value={channel.id}>
                        {`#${channel.name}`}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
              <Select
                value={keep}
                onValueChange={(value) => value && setKeep(value as "forever" | "days")}
              >
                <SelectTrigger size="sm" aria-label={gt`How long to keep`}>
                  <SelectValue>{keepLabel(keep)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {(["forever", "days"] as const).map((value) => (
                    <SelectItem key={value} value={value}>
                      {keepLabel(value)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {keep === "days" ? (
                <div className="w-20">
                  <Input
                    aria-label={gt`Days to keep`}
                    placeholder={gt`Days`}
                    inputMode="numeric"
                    value={days}
                    onChange={(e) => setDays(e.currentTarget.value)}
                  />
                </div>
              ) : null}
              <Button
                size="xs"
                disabled={admin.disabled || !daysValid || !targetValid}
                onClick={() => (keepDays === null ? void save() : setConfirming(true))}
              >
                <T context="verb, saves a retention policy">Set</T>
              </Button>
            </div>
          }
        >
          {typedChannel && directory.error !== null ? (
            <LoadFailedRow
              title={gt`Could not load channels`}
              error={directory.error}
              onRetry={directory.refresh}
            />
          ) : typedChannel ? (
            <p className="px-4 pb-3 text-muted-foreground text-xs">
              {gt`Compliance Officers with an open compliance session pick the channel by name. Otherwise, enter the channel's ID.`}
            </p>
          ) : null}
        </SettingsRow>
      ) : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Delete messages after ${plural({ count: keepDays ?? 0 }, { one: part`${{ count: keepDays ?? 0 }} day`, other: part`${{ count: keepDays ?? 0 }} days` })}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt`Messages older than that, which no legal hold covers, are deleted for good. To stop it, set this back to Keep forever.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                void save();
              }}
            >
              <T>Delete old messages</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <FailureNote failure={admin.failure} />
    </SettingsSection>
  );
}
