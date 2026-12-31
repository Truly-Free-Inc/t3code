import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import { githubEmojiMap } from "@t3tools/client-runtime/pull-request-markdown";
import { parsePingReminder, parsePingTime } from "@t3tools/client-runtime/state/ping-command-times";
import {
  parsePingCommand,
  parsePingStatus,
  pingCommandsFor,
  pingLocalReplies,
  pingMe,
  pingPeopleNamed,
  pingShrug,
  withLocalReply,
  type PingCommand,
  type PingCommandId,
  type PingLocalReply,
} from "@t3tools/client-runtime/state/ping-commands";
import { reminderTarget, scheduleMessage } from "@t3tools/client-runtime/state/ping-later";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateUpdate } from "@t3tools/contracts/pingState";
import {
  teamRelayConversationKey,
  type TeamRelayChatAction,
  type TeamRelayChatChannel,
  type TeamRelayChatOverview,
  type TeamRelayChatPerson,
  type TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import { TEAM_RELAY_STATUS_TEXT_MAX } from "@t3tools/contracts/teamRelayPeople";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { requestPingView, usePingServerConfig } from "./pingSidebarStorage.ts";

export type PingCommandOutcome =
  | { readonly _tag: "done" }
  | { readonly _tag: "keep" }
  | { readonly _tag: "message"; readonly content: string };

interface CommandInput {
  readonly args: string;
  readonly picked: ReadonlyArray<TeamRelayChatPerson>;
  readonly commands: ReadonlyArray<PingCommand>;
  readonly reply: (text: string, extra?: Partial<PingLocalReply>) => void;
  readonly refuse: (text: string) => PingCommandOutcome;
}

type Handler = (input: CommandInput) => PingCommandOutcome | Promise<PingCommandOutcome>;

const DONE: PingCommandOutcome = { _tag: "done" };

const timeLabel = (at: number) => {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
};

/**
 * Slash command table and runner for Nitro's Ping composer (flag `slashCommands`).
 * Returns `undefined` while the flag is off so the composer behaves identically to before.
 */
export function useNitroPingSlashCommands(props: {
  readonly environmentId: EnvironmentId;
  readonly place: string;
  readonly overview: TeamRelayChatOverview;
  readonly channel: TeamRelayChatChannel | undefined;
  readonly isOrgAdmin: boolean;
  readonly hasTruSphere: boolean;
  readonly onOpenConversation: (conversationKey: string) => void;
  readonly onOpenNewMessage: () => void;
  readonly onOpenSearch: (initialQuery: string) => void;
  readonly onLeft: () => void;
  readonly onShowPreviews: (show: boolean) => void;
  readonly onSummarize?: () => void;
}):
  | {
      readonly list: ReadonlyArray<PingCommand>;
      readonly run: (
        text: string,
        picked: ReadonlyArray<TeamRelayChatPerson>,
      ) => Promise<PingCommandOutcome | null>;
    }
  | undefined {
  const {
    environmentId,
    place,
    overview,
    channel,
    isOrgAdmin,
    hasTruSphere,
    onOpenConversation,
    onOpenNewMessage,
    onOpenSearch,
    onLeft,
    onShowPreviews,
    onSummarize,
  } = props;
  const m = useMessages();
  const config = usePingServerConfig(environmentId);

  if (!isPingFeatureOn(config, "slashCommands")) return undefined;

  const failed = (result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("The request failed."));

  const act = async (input: TeamRelayChatAction, { refuse }: CommandInput) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input },
      { reportFailure: false },
    );
    return result._tag === "Success"
      ? { value: result.value, refused: null }
      : { value: null, refused: refuse(failed(result)) };
  };

  const open = (next: TeamRelayConversation) => onOpenConversation(teamRelayConversationKey(next));

  const startDm = async (input: CommandInput, missing: (name: string) => string) => {
    const { args, picked, refuse } = input;
    const { people, rest } = pingPeopleNamed(
      args.startsWith("@") ? args : `@${args}`,
      overview,
      picked,
    );
    if (people.length === 0 || rest !== "") {
      return refuse(missing(rest.replace(/^@/, "") || args));
    }
    const { value, refused } = await act(
      { _tag: "startDm", people: people.map((person) => person.pubkey) },
      input,
    );
    if (refused) return refused;
    if (value?.groupId) open({ _tag: "group", groupId: value.groupId });
    return DONE;
  };

  const openTarget: Handler = (input) => {
    const { args } = input;
    const named = args.replace(/^#/, "").trim().toLowerCase();
    const target = args.startsWith("@")
      ? undefined
      : overview.channels.find(
          (candidate) =>
            (candidate.kind === "public" || candidate.kind === "private") &&
            candidate.name.toLowerCase() === named,
        );
    if (!target) {
      return startDm(input, (name) => m(msg`Nobody and no channel here is called “${{ name }}”.`));
    }
    open({ _tag: "group", groupId: target.groupId });
    return DONE;
  };

  const setPresence =
    (away: boolean): Handler =>
    async (input) => {
      const { refused } = await act({ _tag: "setPresence", away }, input);
      if (refused) return refused;
      input.reply(
        away
          ? m(msg("You show as away on this computer until you use /active."))
          : m(msg("You no longer show as away on this computer.")),
      );
      return DONE;
    };

  const editChannel =
    (change: (args: string) => { readonly name?: string; readonly about?: string }): Handler =>
    async (input) => {
      if (!channel) return DONE;
      const { refused } = await act(
        { _tag: "editMetadata", groupId: channel.groupId, ...change(input.args) },
        input,
      );
      if (refused) return refused;
      appAtomRegistry.refresh(teamRelayEnvironment.chatOverview({ environmentId, input: {} }));
      input.reply(m(msg("Channel updated.")));
      return DONE;
    };

  const handlers: Partial<Record<PingCommandId, Handler>> = {
    remind: async (input) => {
      const { args, picked, reply, refuse } = input;
      if (/^[@#]/.test(args)) {
        if (!isPingFeatureOn(config, "scheduledSend")) {
          return refuse(m(msg("Reminders are only for you for now. Start with “me”.")));
        }
        const target = reminderTarget(args, overview, picked);
        if (!target) {
          return refuse(
            m(
              msg(
                "Name a person (@name) or a channel (#channel) you've joined, followed by what and when.",
              ),
            ),
          );
        }
        const reminder = parsePingReminder(target.rest, new Date());
        if (!reminder) {
          return refuse(
            m(msg("Say what and when, such as “/remind #general standup tomorrow at 9am”.")),
          );
        }
        let targetGroupId: string | undefined;
        if ("groupId" in target) {
          targetGroupId = target.groupId;
        } else {
          const { value, refused } = await act({ _tag: "startDm", people: [target.pubkey] }, input);
          if (refused) return refused;
          targetGroupId = value?.groupId;
        }
        if (!targetGroupId) return refuse(m(msg("Couldn't find that conversation.")));
        const update = scheduleMessage(randomUUID(), {
          groupId: targetGroupId,
          content: reminder.what,
          attachments: [],
          sendAt: reminder.at,
          hostKey: overview.me,
        });
        const result = await runAtomCommand(
          appAtomRegistry,
          teamRelayEnvironment.updatePingState,
          { environmentId, input: update },
          { reportFailure: false },
        );
        if (result._tag !== "Success") return refuse(failed(result));
        reply(
          m(
            msg`Scheduled for ${{ time: timeLabel(reminder.at) }} (sends when this computer is on): ${{ what: reminder.what }}`,
          ),
        );
        return DONE;
      }
      const reminder = parsePingReminder(args.replace(/^me(?:\s+|$)/i, ""), new Date());
      if (!reminder) {
        return refuse(
          m(msg("Say what and when, such as “/remind me send the notes tomorrow at 9am”.")),
        );
      }
      const update: PingStateUpdate = {
        doc: "later",
        changes: [
          {
            id: randomUUID(),
            value: {
              text: reminder.what,
              state: "in_progress",
              remindAt: reminder.at,
              createdAt: Date.now(),
            },
          },
        ],
      };
      const result = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.updatePingState,
        { environmentId, input: update },
        { reportFailure: false },
      );
      if (result._tag !== "Success") return refuse(failed(result));
      reply(
        m(msg`Saved to Later for ${{ time: timeLabel(reminder.at) }}: ${{ what: reminder.what }}`),
      );
      return DONE;
    },
    ...(hasTruSphere
      ? {
          status: async ({ args, reply, refuse }) => {
            const status = parsePingStatus(args, (code) => githubEmojiMap().get(code));
            if (status === "too-long") {
              return refuse(
                m(msg`A status can be up to ${{ max: TEAM_RELAY_STATUS_TEXT_MAX }} characters.`),
              );
            }
            const result = await runAtomCommand(
              appAtomRegistry,
              teamRelayEnvironment.updateMyProfile,
              { environmentId, input: { status } },
              { reportFailure: false },
            );
            if (result._tag !== "Success") return refuse(failed(result));
            reply(
              status === null
                ? m(msg("Your status is cleared."))
                : m(
                    msg`Your status is ${{ status: [status.emoji, status.text].filter(Boolean).join(" ") }}`,
                  ),
            );
            return DONE;
          },
        }
      : {}),
    away: setPresence(true),
    active: setPresence(false),
    dnd: async (input) => {
      const phrase = input.args.replace(/^(?:for|until)\s+/i, "");
      const ending = /^(?:off|end|stop)$/i.test(phrase);
      const until = ending ? null : parsePingTime(phrase, new Date());
      if (until === null && !ending) {
        return input.refuse(m(msg("Say for how long, such as “/dnd 1 hour” or “/dnd until 3pm”.")));
      }
      const { refused } = await act({ _tag: "setPresence", doNotDisturbUntil: until }, input);
      if (refused) return refused;
      input.reply(
        until === null
          ? m(msg("Do Not Disturb is off on this computer."))
          : m(msg`Do Not Disturb is on for this computer until ${{ time: timeLabel(until) }}.`),
      );
      return DONE;
    },
    topic: editChannel((about) => ({ about })),
    rename: editChannel((name) => ({ name: name.replace(/^#/, "") })),
    invite: async (input) => {
      if (!channel) return DONE;
      const { people, rest } = pingPeopleNamed(input.args, overview, input.picked);
      if (people.length === 0 || rest !== "") {
        return input.refuse(m(msg`Nobody here is called “${{ name: rest || input.args }}”.`));
      }
      const joinable = overview.people.filter(
        (person) =>
          person.sameAs === undefined && (!person.bot || person.botCanJoinChannels === true),
      );
      const barred = people.find(
        (person) => !joinable.some((candidate) => candidate.pubkey === person.pubkey),
      );
      if (barred) {
        return input.refuse(m(msg`${{ name: barred.displayName }} can't be added to channels.`));
      }
      const adding = people.filter((person) => !channel.members.includes(person.pubkey));
      if (adding.length === 0) return input.refuse(m(msg("They're already in this channel.")));
      const { refused } = await act(
        {
          _tag: "putUser",
          groupId: channel.groupId,
          people: adding.map((person) => person.pubkey),
        },
        input,
      );
      if (refused) return refused;
      appAtomRegistry.refresh(teamRelayEnvironment.chatOverview({ environmentId, input: {} }));
      input.reply(
        m(msg`Added ${{ names: adding.map((person) => person.displayName).join(", ") }}.`),
      );
      return DONE;
    },
    leave: async (input) => {
      if (!channel) return DONE;
      if (channel.kind === "private") {
        const confirmed = await confirmAlert({
          title: m(msg("Leave private channel?")),
          message: m(msg("You'll need an invitation from a member to rejoin.")),
          confirmTitle: m(msg("Leave")),
          destructive: true,
        });
        if (!confirmed) return DONE;
      }
      const { refused } = await act({ _tag: "leave", groupId: channel.groupId }, input);
      if (refused) return refused;
      onLeft();
      return DONE;
    },
    archive: async (input) => {
      if (!channel) return DONE;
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
      if (!confirmed) return DONE;
      const { refused } = await act({ _tag: "archiveChannel", groupId: channel.groupId }, input);
      if (refused) return refused;
      input.reply(m(msg("Channel archived.")));
      return DONE;
    },
    msg: openTarget,
    dm: (input) => {
      if (input.args !== "") {
        return startDm(input, (name) => m(msg`Nobody here is called “${{ name }}”.`));
      }
      onOpenNewMessage();
      return DONE;
    },
    search: ({ args }) => {
      onOpenSearch(args);
      return DONE;
    },
    ...(isPingFeatureOn(config, "activity")
      ? {
          mentions: () => {
            requestPingView("activity");
            onLeft();
            return DONE;
          },
        }
      : {}),
    saved: () => {
      requestPingView(isPingFeatureOn(config, "later") ? "later" : "saved");
      onLeft();
      return DONE;
    },
    ...(onSummarize
      ? {
          summarize: () => {
            onSummarize();
            return DONE;
          },
        }
      : {}),
    drafts: () => {
      requestPingView("drafts");
      onLeft();
      return DONE;
    },
    shrug: ({ args }) => ({ _tag: "message", content: pingShrug(args) }),
    me: ({ args }) => ({ _tag: "message", content: pingMe(args) }),
    collapse: ({ reply }) => {
      onShowPreviews(false);
      reply(m(msg("Image previews are hidden until you use /expand or reopen this conversation.")));
      return DONE;
    },
    expand: ({ reply }) => {
      onShowPreviews(true);
      reply(m(msg("Image previews are showing.")));
      return DONE;
    },
    help: ({ reply, commands }) => {
      reply(m(msg("Commands you can use here:")), { commands });
      return DONE;
    },
  };

  const list = pingCommandsFor(
    {
      kind: channel?.kind ?? "confidential",
      orgAdmin: isOrgAdmin,
      isOn: (feature) => isPingFeatureOn(config, feature),
    },
    (id) => handlers[id as PingCommandId] !== undefined,
  );
  if (list.length === 0) return undefined;

  const say = (text: string, extra: Partial<PingLocalReply> = {}) => {
    const reply: PingLocalReply = { id: randomUUID(), tone: "info", text, ...extra };
    appAtomRegistry.update(pingLocalReplies(place), (all) => withLocalReply(all, reply));
  };
  const refuse = (text: string): PingCommandOutcome => {
    say(text, { tone: "error" });
    return { _tag: "keep" };
  };

  return {
    list,
    run: async (text, picked) => {
      const parsed = parsePingCommand(text, list);
      if (parsed === null) return null;
      if (parsed.command === null) {
        return refuse(
          m(
            msg`There's no /${{ name: parsed.name }} command here. Type /help for the list, or put a space first to send it as a message.`,
          ),
        );
      }
      const { command, args } = parsed;
      if (command.needsArgs && args === "") {
        return refuse(
          m(
            msg`Add more after it: /${{ name: command.name }} ${{ args: command.args ? m(command.args) : "" }}`,
          ),
        );
      }
      const handler = handlers[command.id as PingCommandId];
      return handler ? await handler({ args, picked, commands: list, reply: say, refuse }) : null;
    },
  };
}

/** "Only visible to you" local command replies in a Ping conversation or thread. */
export function PingEphemeralReplies(props: { readonly place: string }) {
  const m = useMessages();
  const theme = useTheme();
  const replies = useAtomValue(pingLocalReplies(props.place));
  if (replies.length === 0) return null;
  return (
    <View layout={{ gap: 8, paddingTop: 6 }}>
      {replies.map((reply) => (
        <View
          key={reply.id}
          layout={{ flexDirection: "row", alignItems: "flex-start", padding: 10, gap: 8 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        >
          <View layout={{ paddingTop: 2 }}>
            <Icon name="eye.slash" size={15} color={theme.muted} />
          </View>
          <View layout={{ flex: 1, gap: 4 }}>
            <Text fontSize={11} color={theme.muted}>
              {m(msg("Only visible to you"))}
            </Text>
            <Text
              fontSize={14}
              color={reply.tone === "error" ? theme.danger : theme.foreground}
              numberOfLines={0}
            >
              {reply.text}
            </Text>
            {reply.commands ? (
              <View layout={{ gap: 4, paddingTop: 4 }}>
                {reply.commands.map((command) => (
                  <Text key={command.id} fontSize={13} color={theme.secondary} numberOfLines={0}>
                    {`/${command.name}${command.args ? ` ${m(command.args)}` : ""}: ${m(command.help)}`}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
          <Pressable
            accessibilityTitle={m(msg("Dismiss"))}
            onPress={() =>
              appAtomRegistry.update(pingLocalReplies(props.place), (all) =>
                all.filter((other) => other.id !== reply.id),
              )
            }
            layout={{ padding: 4 }}
          >
            <Icon name="xmark" size={13} color={theme.muted} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
