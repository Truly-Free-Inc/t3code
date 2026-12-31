import { githubEmojiMap } from "@t3tools/client-runtime/pull-request-markdown";
import {
  matchPingCommands,
  parsePingCommand,
  pingCommandQuery,
  type PingCommand,
} from "@t3tools/client-runtime/state/ping-commands";
import {
  pingBotCommands,
  pingEmojiMatches,
  pingRepliesOnly,
} from "@t3tools/client-runtime/state/ping-emoji";
import { scheduleMessage } from "@t3tools/client-runtime/state/ping-later";
import {
  matchPingGroupTargets,
  pingGroupMentionFields,
  pingGroupMentionsIn,
  pingGroupTargets,
} from "@t3tools/client-runtime/state/ping-mentions";
import type { PingActivity } from "@t3tools/client-runtime/state/ping-sidebar";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import {
  completeMention,
  displayName,
  draftMentions,
  mentionQuery,
  newClientOperationId,
  otherPeople,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import {
  formatQuoteReply,
  quoteExcerpt,
} from "@t3tools/client-runtime/state/team-relay-messaging-actions";
import {
  applyMessagingFormat,
  insertMentionTrigger,
  type MessagingFormatAction,
} from "@t3tools/client-runtime/state/team-relay-messaging-formatting";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingEmoji } from "@t3tools/contracts/pingAdmin";
import type {
  TeamRelayChatAction,
  TeamRelayChatChannel,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
  TeamRelayChatPerson,
  TeamRelayConversation,
} from "@t3tools/contracts/teamRelayChat";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  EmojiShortcodeSuggestionsRow,
  FormatRow,
  MentionSuggestionsRow,
  SlashCommandSuggestions,
  TypingStrip,
} from "./MessagingComposerParts.tsx";
import { teamRelayEnvironment } from "./messagingState.ts";
import { pickAndUploadPingFile } from "./pingFilesTransfer.ts";
import { pickPingDateTime, useNitroComposerDraft } from "./pingLaterSync.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";
import type { PingCommandOutcome } from "./pingSlashCommands.tsx";

function focusOnMount(input: TextInputRef | null) {
  input?.focus();
}

/**
 * Ping conversation composer footer: handles archived/restore notice, join button,
 * replies-only posting notice, synced draft queue, scheduled send, slash command menu,
 * group mentions, custom emoji shortcodes, file uploads, bot commands, quote replies, and edits.
 */
export function PingConversationComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly conversationKey: string;
  readonly conversation: TeamRelayConversation;
  readonly channel: TeamRelayChatChannel | undefined;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly presenceNow: number;
  readonly rootId: string | null;
  readonly draftId: string;
  readonly activity: PingActivity;
  readonly focusComposer: boolean | undefined;
  readonly failure: string | null;
  readonly setFailure: (error: string | null) => void;
  readonly editing: TeamRelayChatMessage | null;
  readonly setEditing: (message: TeamRelayChatMessage | null) => void;
  readonly editDraft: string;
  readonly setEditDraft: (value: string) => void;
  readonly composerKey: number;
  readonly bumpComposerKey: () => void;
  readonly replyingTo: TeamRelayChatMessage | null;
  readonly setReplyingTo: (message: TeamRelayChatMessage | null) => void;
  readonly isOrgAdmin: boolean;
  readonly filesOn: boolean;
  readonly mentionsOn: boolean;
  readonly emojiOn: boolean;
  readonly emojiCatalog: ReadonlyMap<string, PingEmoji>;
  readonly channelAdminOn: boolean;
  readonly slashCommandsOn: boolean;
  readonly slashCommands:
    | {
        readonly list: ReadonlyArray<PingCommand>;
        readonly run: (
          text: string,
          picked: ReadonlyArray<TeamRelayChatPerson>,
        ) => Promise<PingCommandOutcome | null>;
      }
    | undefined;
  readonly runAction: (input: TeamRelayChatAction, fallback: string) => Promise<unknown | null>;
}) {
  const {
    environmentId,
    conversation,
    channel,
    overview,
    live,
    presenceNow,
    rootId,
    draftId: id,
    activity,
    focusComposer,
    failure,
    setFailure,
    editing,
    setEditing,
    editDraft,
    setEditDraft,
    composerKey,
    bumpComposerKey,
    replyingTo,
    setReplyingTo,
    isOrgAdmin,
    filesOn,
    mentionsOn,
    emojiOn,
    emojiCatalog,
    channelAdminOn,
    slashCommandsOn,
    slashCommands,
    runAction,
  } = props;
  const m = useMessages();
  const theme = useTheme();
  const bottomInset = useBottomInset();

  const groupId = conversation._tag === "group" ? conversation.groupId : null;
  const confidential = conversation._tag === "confidential";
  const readOnly = channel?.archived === true;
  const mustJoin = channel !== undefined && !channel.member;
  const repliesOnly = pingRepliesOnly(channel);
  const canPostHere = !readOnly && !mustJoin && (rootId !== null || !repliesOnly);

  const allGroupTargets =
    mentionsOn && !confidential
      ? pingGroupTargets({ overview, channel, presence: live?.presence, now: presenceNow })
      : [];

  const {
    current: syncedDraft,
    changeDraft,
    actions: laterActions,
    resolveConflict,
  } = useNitroComposerDraft({
    environmentId,
    overview,
    activity,
    key: id,
    groups: allGroupTargets,
  });

  const [uploadingFile, setUploadingFile] = useState(false);
  const [selectedBotCommandId, setSelectedBotCommandId] = useState<string | null>(null);
  const [alsoToChannel, setAlsoToChannel] = useState(false);
  const [operationId, setOperationId] = useState(newClientOperationId);
  const lastTypedSent = useRef(0);

  const draft = editing !== null ? editDraft : syncedDraft.text;
  const pickedPeople = editing !== null ? [] : syncedDraft.picked;
  const stagedAttachments = editing !== null ? [] : syncedDraft.attachments;

  const setDraft = (value: string) => {
    if (editing !== null) {
      setEditDraft(value);
      return;
    }
    changeDraft({ text: value });
    if (!value.startsWith("/")) setSelectedBotCommandId(null);
  };

  const effectiveAttachments = filesOn ? stagedAttachments : [];

  const botCommands =
    slashCommandsOn && groupId !== null && !confidential
      ? pingBotCommands(channel?.botCommands)
      : [];
  const commandName = draft.startsWith("/") ? draft.split(/\s/, 1)[0] : undefined;
  const botMatches = botCommands.filter((candidate) => `/${candidate.name}` === commandName);
  const activeBotCommand = selectedBotCommandId
    ? botMatches.find((candidate) => candidate.id === selectedBotCommandId)
    : botMatches.length === 1
      ? botMatches[0]
      : undefined;

  const cmdQuery =
    (slashCommands !== undefined || botCommands.length > 0) && editing === null
      ? pingCommandQuery(draft, draft.length)
      : null;
  const matchedSlash =
    cmdQuery !== null ? matchPingCommands(cmdQuery, slashCommands?.list ?? []) : [];
  const matchedBotCommands =
    cmdQuery !== null ? botCommands.filter((candidate) => candidate.name.startsWith(cmdQuery)) : [];

  const parsedBuiltin = slashCommands ? parsePingCommand(draft, slashCommands.list)?.command : null;
  const notifies = !parsedBuiltin || parsedBuiltin.sends === true;

  const mQuery = cmdQuery === null ? mentionQuery(draft) : null;
  const personSuggestions =
    mQuery === null || confidential
      ? []
      : otherPeople(overview)
          .filter((person) => person.displayName.toLowerCase().startsWith(mQuery.toLowerCase()))
          .slice(0, 5);
  const groupSuggestions =
    mQuery !== null && notifies && !activeBotCommand
      ? matchPingGroupTargets(mQuery, allGroupTargets)
      : [];

  const shortcodeMatch =
    emojiOn && cmdQuery === null && mQuery === null
      ? /(?:^|\s):([a-z0-9_+-]{1,32})$/i.exec(draft)
      : null;
  const emojiSuggestions = shortcodeMatch
    ? [
        ...pingEmojiMatches(overview.emoji ?? [], shortcodeMatch[1]!, 8),
        ...[...githubEmojiMap().entries()]
          .filter(([alias]) => alias.startsWith(shortcodeMatch[1]!.toLowerCase()))
          .slice(0, 8)
          .map(([alias, emoji]) => ({ alias, emoji })),
      ].slice(0, 8)
    : [];

  const notifyTyping = (nextText = draft) => {
    if (
      groupId === null ||
      !canPostHere ||
      (slashCommandsOn && nextText.trimStart().startsWith("/"))
    )
      return;
    const now = Date.now();
    if (now - lastTypedSent.current < 3000) return;
    lastTypedSent.current = now;
    void runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "typing", groupId } },
      { reportFailure: false },
    );
  };

  const applyFormat = (action: MessagingFormatAction) => {
    const end = draft.length;
    const formatted = applyMessagingFormat(draft, { start: end, end }, action);
    setDraft(formatted.text);
    bumpComposerKey();
    notifyTyping(formatted.text);
  };

  const triggerMention = () => {
    const end = draft.length;
    const formatted = insertMentionTrigger(draft, { start: end, end });
    setDraft(formatted.text);
    bumpComposerKey();
  };

  const attachFile = async (source: "media" | "document") => {
    if (groupId === null || uploadingFile) return;
    setUploadingFile(true);
    setFailure(null);
    const uploaded = await pickAndUploadPingFile(environmentId, groupId, source, m);
    setUploadingFile(false);
    if (!uploaded.ok) {
      setFailure(uploaded.error);
      return;
    }
    if (uploaded.attachment) {
      const attachment = uploaded.attachment;
      changeDraft((current) => ({
        attachments: [...current.attachments, attachment],
      }));
    }
  };

  const scheduleSend = async () => {
    if (groupId === null || confidential || editing !== null) return;
    const content = draft.trim();
    if (content.length === 0 && effectiveAttachments.length === 0) return;
    if (draft.startsWith("/")) {
      setFailure(m(msg("Slash commands can't be scheduled. Send them directly.")));
      return;
    }
    const groupsNamed = mentionsOn
      ? pingGroupMentionsIn(content, allGroupTargets, pickedPeople)
      : [];
    const { groupMention, userGroups } = pingGroupMentionFields(groupsNamed);
    if (userGroups && userGroups.length > 0) {
      setFailure(
        m(
          msg(
            "User group mentions can't be scheduled yet. Send them now or remove the group mention.",
          ),
        ),
      );
      return;
    }
    const sendAt = await pickPingDateTime({
      title: m(
        msg(
          "Schedule send (this computer must be on; if offline, the message sends when it reconnects)",
        ),
      ),
      confirmTitle: m(msg("Schedule send")),
      m,
    });
    if (sendAt === null) return;
    const payload =
      replyingTo !== null
        ? formatQuoteReply(
            displayName(replyingTo.author, overview.people),
            replyingTo.content,
            content,
          )
        : content;
    const mentions = draftMentions(content, overview, pickedPeople);
    const update = scheduleMessage(randomUUID(), {
      groupId,
      ...(rootId !== null ? { rootId } : {}),
      content: payload,
      attachments: [...effectiveAttachments],
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(groupMention ? { groupMention } : {}),
      ...(rootId !== null && replyingTo !== null && replyingTo.id !== rootId
        ? { replyTo: replyingTo.id }
        : {}),
      ...(rootId !== null && !repliesOnly && alsoToChannel ? { alsoToChannel: true } : {}),
      sendAt,
      hostKey: overview.me,
    });
    const ok = await laterActions.save(update);
    if (!ok) return;
    setReplyingTo(null);
    setSelectedBotCommandId(null);
    changeDraft({ text: "", picked: [], attachments: [] });
    bumpComposerKey();
    showBriefToast(
      m(
        msg`Scheduled for ${{
          time: new Date(sendAt).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        }}`,
      ),
    );
  };

  const send = async () => {
    let content = draft.trim();
    if (content.length === 0 && effectiveAttachments.length === 0) return;
    if (editing !== null && groupId !== null) {
      const done = await runAction(
        { _tag: "edit", groupId, eventId: editing.id, content, clientOperationId: operationId },
        m(msg("Couldn't save the edit.")),
      );
      if (done === null) return;
      setEditing(null);
      setEditDraft("");
      bumpComposerKey();
      setOperationId(newClientOperationId());
      return;
    }
    if (!activeBotCommand && (botMatches.length > 0 || selectedBotCommandId !== null)) {
      setFailure(m(msg("Choose a bot from the slash menu before sending.")));
      return;
    }
    if (activeBotCommand && effectiveAttachments.length > 0) {
      setFailure(m(msg("Remove attachments before sending a bot command.")));
      return;
    }
    if (slashCommands && !activeBotCommand) {
      const outcome = await slashCommands.run(draft, pickedPeople);
      if (outcome?._tag === "keep") return;
      if (outcome?._tag === "done") {
        changeDraft({ text: "", picked: [] });
        bumpComposerKey();
        return;
      }
      if (outcome) content = outcome.content;
    }
    const payload =
      replyingTo !== null
        ? formatQuoteReply(
            displayName(replyingTo.author, overview.people),
            replyingTo.content,
            content,
          )
        : content;
    const mentions = draftMentions(content, overview, pickedPeople);
    const groupsNamed =
      mentionsOn && !confidential && !activeBotCommand
        ? pingGroupMentionsIn(content, allGroupTargets, pickedPeople)
        : [];
    const sent =
      conversation._tag === "confidential"
        ? await runAction(
            {
              _tag: "sendConfidential",
              peer: conversation.peer,
              content: payload,
              clientOperationId: operationId,
            },
            m(msg("Couldn't send the message.")),
          )
        : activeBotCommand
          ? await runAction(
              {
                _tag: "botCommand",
                groupId: conversation.groupId,
                bot: activeBotCommand.bot,
                content: payload,
                ...(mentions.length > 0 ? { mentions } : {}),
                ...(rootId === null ? {} : { rootId, ...(repliesOnly ? {} : { alsoToChannel }) }),
              },
              m(msg("Couldn't send the message.")),
            )
          : await runAction(
              {
                _tag: "post",
                groupId: conversation.groupId,
                content: payload,
                clientOperationId: operationId,
                ...(mentions.length > 0 ? { mentions } : {}),
                ...pingGroupMentionFields(groupsNamed),
                ...(effectiveAttachments.length > 0 ? { attachments: effectiveAttachments } : {}),
                ...(rootId === null
                  ? {}
                  : {
                      rootId,
                      alsoToChannel: repliesOnly ? false : alsoToChannel,
                      ...(replyingTo !== null && replyingTo.id !== rootId
                        ? { replyTo: replyingTo.id }
                        : {}),
                    }),
              },
              m(msg("Couldn't send the message.")),
            );
    if (sent === null) return;
    activity.sent({
      key: props.conversationKey,
      ...(rootId ? { rootId } : {}),
      excerpt: confidential ? "" : content.slice(0, 120),
    });
    setReplyingTo(null);
    setSelectedBotCommandId(null);
    changeDraft({ text: "", picked: [], attachments: [] });
    bumpComposerKey();
    setOperationId(newClientOperationId());
  };

  const canScheduleHere =
    laterActions.scheduled && groupId !== null && !confidential && editing === null;

  return (
    <View>
      {failure === null ? null : (
        <Text
          fontSize={14}
          color={theme.danger}
          numberOfLines={0}
          layout={{ paddingLeft: 16, paddingRight: 16 }}
        >
          {failure}
        </Text>
      )}
      <TypingStrip live={live} overview={overview} />
      <View
        layout={{ gap: 8, padding: 12, paddingBottom: 12 + bottomInset }}
        style={{ background: theme.groupedCard }}
      >
        {readOnly ? (
          <View layout={{ gap: 8 }}>
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg("This channel is archived. Its messages are kept, but no one can post."))}
            </Text>
            {groupId !== null && isOrgAdmin && (channelAdminOn || slashCommandsOn) ? (
              <Button
                compact
                label={m(msg("Restore channel"))}
                onPress={() =>
                  void runAction(
                    { _tag: "restoreChannel", groupId },
                    m(msg("Couldn't restore the channel.")),
                  )
                }
              />
            ) : null}
          </View>
        ) : mustJoin && groupId !== null ? (
          <Button
            tone="primary"
            label={m(msg("Join channel"))}
            onPress={() =>
              void runAction({ _tag: "join", groupId }, m(msg("Couldn't join the channel.")))
            }
          />
        ) : repliesOnly && rootId === null && editing === null ? (
          <Text fontSize={14} color={theme.muted} numberOfLines={0}>
            {m(msg("Only admins can post here. You can reply in threads."))}
          </Text>
        ) : (
          <>
            {resolveConflict !== null && editing === null ? (
              <View
                layout={{ gap: 6, padding: 8 }}
                style={{ background: theme.warningBackground, cornerRadius: 10 }}
              >
                <Text fontSize={12} color={theme.warningForeground} numberOfLines={0}>
                  {m(
                    msg(
                      "This draft changed on another computer. Keep your local draft or use the synced one.",
                    ),
                  )}
                </Text>
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    compact
                    label={m(msg("Save mine"))}
                    onPress={() => {
                      resolveConflict(true);
                      bumpComposerKey();
                    }}
                  />
                  <Button
                    compact
                    label={m(msg("Use synced"))}
                    onPress={() => {
                      resolveConflict(false);
                      bumpComposerKey();
                    }}
                  />
                </View>
              </View>
            ) : null}
            {editing === null ? null : (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text fontSize={12} color={theme.muted}>
                  {m(msg("Editing message"))}
                </Text>
                <Button
                  compact
                  label={m(msg("Cancel"))}
                  onPress={() => {
                    setEditing(null);
                    setEditDraft("");
                    bumpComposerKey();
                  }}
                />
              </View>
            )}
            {replyingTo === null || editing !== null ? null : (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: 8,
                  gap: 8,
                }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                    {m(
                      msg`Replying to ${{ name: displayName(replyingTo.author, overview.people) }}`,
                    )}
                  </Text>
                  <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                    {quoteExcerpt(replyingTo.content)}
                  </Text>
                </View>
                <Pressable onPress={() => setReplyingTo(null)}>
                  <Text fontSize={13} color={theme.muted}>
                    {"✕"}
                  </Text>
                </Pressable>
              </View>
            )}
            {effectiveAttachments.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {effectiveAttachments.map((attachment) => (
                  <Pressable
                    key={attachment.sha256}
                    onPress={() =>
                      changeDraft({
                        attachments: stagedAttachments.filter(
                          (item) => item.sha256 !== attachment.sha256,
                        ),
                      })
                    }
                    layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text fontSize={12} color={theme.foreground}>
                      {`📎 ${attachment.name} ✕`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <SlashCommandSuggestions
              commands={matchedSlash}
              botCommands={matchedBotCommands}
              overview={overview}
              onPickCommand={(command) => {
                setDraft(`/${command.name}${command.args ? " " : ""}`);
                setSelectedBotCommandId(null);
                bumpComposerKey();
              }}
              onPickBotCommand={(command) => {
                setDraft(`/${command.name} `);
                setSelectedBotCommandId(command.id);
                bumpComposerKey();
              }}
            />
            <MentionSuggestionsRow
              people={personSuggestions}
              groups={groupSuggestions}
              onPickPerson={(person) => {
                changeDraft({
                  text: completeMention(draft, person.displayName),
                  picked: pickedPeople.some((entry) => entry.pubkey === person.pubkey)
                    ? pickedPeople
                    : [...pickedPeople, person],
                });
                bumpComposerKey();
              }}
              onPickGroup={(target) => {
                setDraft(completeMention(draft, target.handle));
                bumpComposerKey();
              }}
            />
            <EmojiShortcodeSuggestionsRow
              environmentId={environmentId}
              matches={emojiSuggestions}
              catalog={emojiCatalog}
              onPick={(emoji) => {
                if (!shortcodeMatch) return;
                const prefix = draft.slice(0, draft.length - shortcodeMatch[1]!.length - 1);
                setDraft(`${prefix}${emoji} `);
                bumpComposerKey();
              }}
            />
            {rootId === null || editing !== null || repliesOnly ? null : (
              <Pressable onPress={() => setAlsoToChannel((value) => !value)}>
                <Text fontSize={14} color={theme.secondary}>
                  {`${alsoToChannel ? "☑" : "☐"} ${channel?.kind === "dm" ? m(msg("Also send to the conversation")) : m(msg("Also send to the channel"))}`}
                </Text>
              </Pressable>
            )}
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <TextInput
                key={composerKey}
                ref={focusComposer === true ? focusOnMount : null}
                multiline
                defaultValue={draft}
                placeholder={rootId === null ? m(msg("Message")) : m(msg("Reply"))}
                onTextChanged={(change) => {
                  setDraft(change.text);
                  if (change.text.trim().length > 0) notifyTyping(change.text);
                }}
                layout={{ flex: 1, minHeight: 40 }}
              />
              {canScheduleHere ? (
                <Button
                  compact
                  label={m(msg("Later"))}
                  disabled={
                    uploadingFile ||
                    (draft.trim().length === 0 && effectiveAttachments.length === 0)
                  }
                  onPress={() => void scheduleSend()}
                />
              ) : null}
              <Button
                compact
                tone="primary"
                label={editing === null ? m(msg("Send")) : m(msg("Save"))}
                disabled={
                  uploadingFile || (draft.trim().length === 0 && effectiveAttachments.length === 0)
                }
                onPress={() => void send()}
              />
            </View>
            <FormatRow
              canMention={!confidential}
              onMention={triggerMention}
              onFormat={applyFormat}
              onAttach={
                filesOn && !confidential && groupId !== null && editing === null
                  ? (source) => void attachFile(source)
                  : undefined
              }
              uploading={uploadingFile}
            />
          </>
        )}
      </View>
    </View>
  );
}
