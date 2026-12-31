import { reminderTarget, scheduleMessage } from "@t3tools/client-runtime/state/ping-later";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { runtime } from "../../lib/runtime";
import { githubEmojiMap } from "@t3tools/client-runtime/pull-request-markdown";
import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  parsePingCommand,
  parsePingStatus,
  pingCommandsFor,
  pingLocalReplies,
  pingMe,
  pingPeopleNamed,
  pingShrug,
  withLocalReply,
  type PingLocalReply,
} from "@t3tools/client-runtime/state/ping-commands";
import { parsePingTime, parsePingReminder } from "@t3tools/client-runtime/state/ping-command-times";
import { pingBotCommands } from "@t3tools/client-runtime/state/ping-emoji";
import { newClientOperationId } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TeamRelayChatAction,
  TeamRelayChatChannel,
  TeamRelayChatOverview,
  TeamRelayChatPerson,
} from "@t3tools/contracts/teamRelayChat";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay, usePingFeatures } from "./messagingState";

export type CommandContext = {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  channel: TeamRelayChatChannel | undefined;
  place: string;
  orgAdmin: boolean;
  trusphere: boolean;
  openView: (view: "mentions" | "later" | "drafts") => void;
  summarize: () => void;
  search: (text: string) => void;
};
export function usePingCommands({
  environmentId,
  overview,
  channel,
  place,
  orgAdmin,
  trusphere,
  openView,
  summarize,
  search,
}: CommandContext) {
  const gt = useGT();
  const m = useMessages();
  const on = usePingFeatures(environmentId);
  const navigation = useNavigation();
  const [replies, setReplies] = useAtom(pingLocalReplies(place));
  const [selected, select] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const act = useAtomCommand(relay.chatAction, { reportFailure: false });
  const profile = useAtomCommand(relay.updateMyProfile, { reportFailure: false });
  const canSetProfile = useAtomValue(relay.updateMyProfile.permissionAtom(environmentId));
  const allowed = useAtomValue(relay.chatAction.permissionAtom(environmentId));
  const update = useAtomCommand(relay.updatePingState, { reportFailure: false });
  const mayUpdate = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const maySummarize = useAtomValue(relay.summarizePing.permissionAtom(environmentId));
  const slash = on("slashCommands");
  const supported = new Set([
    "away",
    "active",
    "dnd",
    "topic",
    "rename",
    "invite",
    "leave",
    "archive",
    "msg",
    "dm",
    "search",
    "shrug",
    "me",
    "help",
  ]);
  if (trusphere && canSetProfile) supported.add("status");
  if (mayUpdate && on("later")) {
    supported.add("saved");
    supported.add("remind");
  }
  if (mayUpdate && (on("drafts") || on("scheduledSend"))) supported.add("drafts");
  if (maySummarize) supported.add("summarize");
  if (on("activity")) supported.add("mentions");
  const commands = slash
    ? pingCommandsFor({ kind: channel?.kind ?? "confidential", orgAdmin, isOn: on }, (id) =>
        supported.has(id),
      )
    : [];
  const bots = slash && allowed ? pingBotCommands(channel?.botCommands) : [];
  const list = [...commands, ...bots];
  const say = (text: string, tone: PingLocalReply["tone"] = "info") => {
    const reply = { id: newClientOperationId(), text, tone };
    setReplies((all) => withLocalReply(all, reply));
    return tone === "info";
  };
  const error = (text: string) => say(text, "error");
  const call = async (input: TeamRelayChatAction) => {
    const result = await act({ environmentId, input });
    if (result._tag === "Success") return result.value;
    error(chatFailure(result, gt`The request failed.`) ?? gt`Try again.`);
    return null;
  };
  const open = (groupId: string) =>
    navigation.dispatch(
      StackActions.push("MessagingConversation", {
        environmentId,
        conversationKey: "g:" + groupId,
      }),
    );
  const execute = async (
    draft: string,
    picked: readonly TeamRelayChatPerson[],
    attachments: boolean,
  ): Promise<boolean | { content: string; bot?: string }> => {
    const plain = { content: draft.trim() };
    const parsed = parsePingCommand(draft, list);
    if (!parsed) return plain;
    if (!parsed.command)
      return slash
        ? error(
            gt`Unknown command /${{ name: parsed.name }}. Type /help for commands or put a space first to send it.`,
          )
        : plain;
    const { command, args } = parsed;
    if (command.needsArgs && !args)
      return error(
        gt`Add more after /${{ name: command.name }} ${{ args: m(command.args) ?? "" }}`,
      );
    if (command.id === "me") return { content: pingMe(args) };
    if (command.id === "shrug") return { content: pingShrug(args) };
    if (attachments) return error(gt`Remove attachments before running this command.`);
    if (!allowed) return error(gt`You don't have permission to run this command.`);
    const matches = bots.filter((b) => b.name === command.name);
    if (matches.length) {
      const bot = selected
        ? matches.find((b) => b.id === selected)
        : matches.length === 1
          ? matches[0]
          : null;
      if (!bot) return error(gt`Choose a bot from the slash menu before sending.`);
      return { ...plain, bot: bot.bot };
    }
    const groupId = channel?.groupId;
    switch (command.id) {
      case "help":
        return say(list.map((c) => "/" + c.name + " · " + m(c.help)).join("\n"));
      case "status": {
        const status = parsePingStatus(args, (code) => githubEmojiMap().get(code));
        if (status === "too-long") return error(gt`That status is too long.`);
        const result = await profile({ environmentId, input: { status } });
        return result._tag === "Success"
          ? say(gt`Status updated.`)
          : error(chatFailure(result, gt`Couldn't update status.`) ?? gt`Try again.`);
      }
      case "away":
      case "active": {
        const away = command.id === "away";
        return (
          !!(await call({ _tag: "setPresence", away })) &&
          say(
            on("notifications")
              ? away
                ? gt`You appear away until you use /active.`
                : gt`You no longer appear away.`
              : away
                ? gt`You appear away on this computer until you use /active.`
                : gt`You no longer appear away on this computer.`,
          )
        );
      }
      case "dnd": {
        const phrase = args.replace(/^(?:for|until)\s+/i, "");
        const off = /^(?:off|end|stop)$/i.test(phrase);
        const until = off ? null : parsePingTime(phrase, new Date());
        if (!off && !until) return error(gt`Try /dnd 1 hour or /dnd off.`);
        return (
          !!(await call({ _tag: "setPresence", doNotDisturbUntil: until })) &&
          say(
            on("notifications")
              ? until
                ? gt`Notifications paused until ${{ time: new Date(until).toLocaleString() }}.`
                : gt`Do Not Disturb is off.`
              : until
                ? gt`Notifications paused on this computer until ${{ time: new Date(until).toLocaleString() }}.`
                : gt`Do Not Disturb is off on this computer.`,
          )
        );
      }
      case "topic":
      case "rename":
        return (
          !!groupId &&
          !!(await call({
            _tag: "editMetadata",
            groupId,
            ...(command.id === "topic" ? { about: args } : { name: args.replace(/^#/, "") }),
          })) &&
          say(gt`Channel updated.`)
        );
      case "msg":
      case "dm":
      case "invite": {
        if (command.id === "dm" && !args) {
          navigation.navigate("NewMessage", { environmentId });
          return true;
        }
        const named =
          command.id === "msg" && !args.startsWith("@")
            ? overview.channels.find(
                (c) =>
                  (c.kind === "public" || c.kind === "private") &&
                  c.name.toLowerCase() === args.replace(/^#/, "").toLowerCase(),
              )
            : undefined;
        if (named) {
          open(named.groupId);
          return true;
        }
        const { people, rest } = pingPeopleNamed(
          args.startsWith("@") ? args : "@" + args,
          overview,
          picked,
        );
        if (!people.length || rest) return error(gt`No match for ${{ name: rest || args }}.`);
        const keys = people.map((p) => p.pubkey);
        if (command.id === "invite" && channel) {
          const barred = people.find((person) => person.botCanJoinChannels === false);
          if (barred) return error(gt`${{ name: barred.displayName }} can't be added to channels.`);
          const adding = keys.filter((k) => !channel.members.includes(k));
          if (!adding.length) return error(gt`They're already in this channel.`);
          return (
            !!(await call({ _tag: "putUser", groupId: channel.groupId, people: adding })) &&
            say(gt`Channel members updated.`)
          );
        }
        const started = await call({ _tag: "startDm", people: keys });
        if (!started?.groupId) return false;
        open(started.groupId);
        return true;
      }
      case "archive":
      case "leave": {
        if (!groupId) return false;
        const archive = command.id === "archive";
        if (archive || channel?.kind === "private") {
          const confirmed = await new Promise<boolean>(
            (resolve) =>
              void Dialog.confirm({
                title: archive
                  ? gt`Archive this channel for everyone?`
                  : gt`Leave this private channel?`,
                message: archive
                  ? gt`Restoring a channel requires an updated relay.`
                  : gt`You'll need an invitation to return.`,
                confirmText: archive ? gt`Archive` : gt`Leave`,
                destructive: true,
                onCancel: () => resolve(false),
                onConfirm: () => resolve(true),
              }),
          );
          if (!confirmed) return false;
        }
        if (!(await call({ _tag: archive ? "archiveChannel" : "leave", groupId }))) return false;
        if (!archive && navigation.canGoBack()) navigation.goBack();
        return true;
      }
      case "search":
        search(args);
        return true;
      case "remind": {
        const others = /^[@#]/.test(args);
        const target = others ? reminderTarget(args, overview, picked) : null;
        if (others && !on("scheduledSend"))
          return error(gt`Turn on Scheduled messages to remind someone else.`);
        if (others && !target) return error(gt`Choose a person or a channel you've joined.`);
        const parsed = parsePingReminder(
          target?.rest ?? args.replace(/^me(?:\s+|$)/i, ""),
          new Date(),
        );
        if (!parsed) return error(gt`Try /remind me send the notes tomorrow at 9am.`);
        const time = new Date(parsed.at).toLocaleString();
        if (target) {
          const destination =
            target.groupId ??
            (target.pubkey
              ? (await call({ _tag: "startDm", people: [target.pubkey] }))?.groupId
              : undefined);
          if (!destination) return false;
          const result = await update({
            environmentId,
            input: scheduleMessage(newClientOperationId(), {
              groupId: destination,
              content: gt`Reminder: ${{ what: parsed.what }}`,
              attachments: [],
              sendAt: parsed.at,
              hostKey: overview.me,
            }),
          });
          return result._tag === "Success"
            ? say(gt`Scheduled for ${{ time }}. Your computer sends the reminder when it's online.`)
            : error(chatFailure(result, gt`Couldn't schedule this reminder.`) ?? gt`Try again.`);
        }
        await runtime.runPromiseExit(requestAgentNotificationPermission);
        const result = await update({
          environmentId,
          input: {
            doc: "later",
            changes: [
              {
                id: newClientOperationId(),
                value: {
                  text: parsed.what,
                  state: "in_progress",
                  createdAt: Date.now(),
                  remindAt: parsed.at,
                },
              },
            ],
          },
        });
        return result._tag === "Success"
          ? say(gt`Saved to Later for ${{ time }}.`)
          : error(chatFailure(result, gt`Couldn't save this reminder.`) ?? gt`Try again.`);
      }
      case "summarize":
        summarize();
        return true;
      case "saved":
      case "drafts":
      case "mentions":
        openView(command.id === "saved" ? "later" : command.id);
        return true;
      default:
        return error(gt`Command unavailable.`);
    }
  };
  const run = async (
    draft: string,
    picked: readonly TeamRelayChatPerson[],
    attachments: boolean,
  ) => {
    setRunning(true);
    return execute(draft, picked, attachments).finally(() => setRunning(false));
  };
  const answers =
    (slash || bots.length > 0) && replies.length ? (
      <View>
        <ScrollView
          style={{ maxHeight: 118 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexDirection: "column-reverse" }}
        >
          {[...replies].reverse().map((reply) => (
            <View key={reply.id} className="gap-1 rounded-xl bg-subtle px-3 py-1">
              <View className="flex-row items-center justify-between">
                <Text className="text-xs text-foreground-muted">{gt`Only visible to you`}</Text>
                <Button
                  tone="text"
                  size="compact"
                  label={gt`Dismiss`}
                  onPress={() => setReplies((all) => all.filter((r) => r.id !== reply.id))}
                />
              </View>
              <Text
                accessibilityLiveRegion="polite"
                className={reply.tone === "error" ? "text-danger-foreground" : "text-foreground"}
              >
                {reply.text}
              </Text>
            </View>
          ))}
        </ScrollView>
      </View>
    ) : null;
  return { list, bots, run, running, answers, select, error };
}
