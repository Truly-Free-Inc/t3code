import { useAtomValue } from "@effect/atom-react";
import { scheduleMessage } from "@t3tools/client-runtime/state/ping-later";
import type { PingActivity } from "@t3tools/client-runtime/state/ping-sidebar";
import { usePingDraft } from "./usePingDraft";
import { PingTime } from "./PingTime";
import { matchPingCommands, pingCommandQuery } from "@t3tools/client-runtime/state/ping-commands";
import { pingEmojiMatches } from "@t3tools/client-runtime/state/ping-emoji";
import {
  matchPingGroupTargets,
  pingGroupMentionsIn,
  pingGroupMentionFields,
  type PingGroupTarget,
} from "@t3tools/client-runtime/state/ping-mentions";
import { usePingCommands, type CommandContext } from "./PingCommands";
import { teamRelayEnvironment as relay, usePingUpdate, usePingFeatures } from "./messagingState";
import {
  MESSAGING_ATTACHMENT_MAX_BYTES,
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
  type FormattedDraft,
  type MessagingFormatAction,
  type TextSelection,
} from "@t3tools/client-runtime/state/team-relay-messaging-formatting";
import type {
  TeamRelayAttachment,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
} from "@t3tools/contracts/teamRelayChat";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView, Pressable, TextInput, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { MessagingFormatBar } from "./MessagingFormatBar";

export function MessagingComposer(props: {
  readonly overview: TeamRelayChatOverview;
  readonly context: CommandContext;
  readonly groups: readonly PingGroupTarget[];
  readonly onInputFocus: (focused: boolean) => void;
  readonly repliesOnly: boolean;
  readonly activity: PingActivity;
  readonly draftKey: string;
  readonly rootId: string | null;
  readonly confidential: boolean;
  readonly inThread: boolean;
  readonly directMessage: boolean;
  readonly editing: TeamRelayChatMessage | null;
  readonly replyingTo: TeamRelayChatMessage | null;
  readonly busy: boolean;
  readonly onTyping?: (() => void) | undefined;
  readonly onCancelEdit: () => void;
  readonly onCancelReply: () => void;
  readonly streamUpload?:
    | ((asset: {
        name: string;
        uri: string;
        mimeType?: string;
      }) => Promise<TeamRelayAttachment | null>)
    | undefined;
  readonly onUpload: (file: {
    readonly name: string;
    readonly mime: string;
    readonly dataBase64: string;
  }) => Promise<TeamRelayAttachment | null>;
  readonly onSend: (send: {
    readonly bot?: string;
    readonly groups: ReturnType<typeof pingGroupMentionFields>;
    readonly content: string;
    readonly attachments: ReadonlyArray<TeamRelayAttachment>;
    readonly mentions: ReadonlyArray<string>;
    readonly alsoToChannel: boolean;
    readonly clientOperationId: string;
  }) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const commands = usePingCommands(props.context);
  const on = usePingFeatures(props.context.environmentId);
  const { environmentId, channel } = props.context;
  const { current, change, resolve } = usePingDraft(
    environmentId,
    props.overview,
    props.activity,
    props.draftKey,
    props.editing?.content,
    props.groups,
  );
  const { text: draft, picked, attachments, alsoToChannel = false } = current;
  const setDraft = (text: string) => {
    if (!text) commands.select(null);
    change(
      {
        text,
        ...(!text ? { picked: [] } : {}),
        ...(props.rootId && props.replyingTo && props.replyingTo.id !== props.rootId
          ? { replyTo: props.replyingTo.id }
          : {}),
      },
      false,
      !props.replyingTo,
    );
  };
  const [choosing, choose] = useState(false);
  const save = usePingUpdate(environmentId);
  const allowed = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const canSchedule =
    on("scheduledSend") && allowed && !!channel && !props.editing && !props.confidential;
  const selection = useRef<TextSelection>({
    start: draft.length,
    end: draft.length,
  });
  // Set only right after the app moves the cursor. Always controlling it makes typing jump.
  const [forcedSelection, setForcedSelection] = useState<TextSelection | undefined>(undefined);
  // Kept across a failed send so the retry reuses it and can't post twice.
  const [operationId, setOperationId] = useState(newClientOperationId);
  const route =
    useRoute<
      RouteProp<{ MessagingConversation: { focusComposer?: boolean } }, "MessagingConversation">
    >();
  const inputRef = useRef<TextInputInstance>(null);
  const query = mentionQuery(draft);
  const active = !props.editing && commands.list.length > 0;
  const commandQuery = active ? pingCommandQuery(draft, draft.length) : null;
  const choices = commandQuery === null ? [] : matchPingCommands(commandQuery, commands.list);
  const commandName =
    active && draft.startsWith("/") ? draft.split(/\s/, 1)[0]?.toLowerCase() : undefined;
  const command = commandName ? commands.list.find((c) => "/" + c.name === commandName) : undefined;
  const groupChoices =
    !props.editing &&
    query !== null &&
    (!command || (command.sends && !command.id.startsWith("bot:")))
      ? matchPingGroupTargets(query, props.groups)
      : [];
  const shortcode =
    on("emoji") && !props.confidential ? /(?:^|\s):([a-z0-9_+-]{0,32})$/i.exec(draft) : null;
  const custom = shortcode
    ? pingEmojiMatches(props.overview.emoji ?? [], shortcode[1] ?? "", 8)
    : [];
  const suggestions =
    query === null || props.confidential
      ? []
      : otherPeople(props.overview)
          .filter((person) => person.displayName.toLowerCase().startsWith(query.toLowerCase()))
          .slice(0, 5);
  const canSend =
    (draft.trim().length > 0 || attachments.length > 0) && !props.busy && !commands.running;

  const handleChangeText = (next: string) => {
    setDraft(next);
    if (next.trim().length > 0 && !(active && next.startsWith("/"))) props.onTyping?.();
  };

  const replaceDraft = (next: FormattedDraft) => {
    setDraft(next.text);
    selection.current = next.selection;
    setForcedSelection(next.selection);
  };

  const applyFormat = (action: MessagingFormatAction) => {
    replaceDraft(applyMessagingFormat(draft, selection.current, action));
    inputRef.current?.focus();
    if (!(active && draft.startsWith("/"))) props.onTyping?.();
  };

  const triggerMention = () => {
    replaceDraft(insertMentionTrigger(draft, selection.current));
    inputRef.current?.focus();
  };

  const attach = async () => {
    const result = await getDocumentAsync({ copyToCacheDirectory: true });
    const asset = result.canceled ? undefined : result.assets[0];
    if (asset === undefined) return;
    if (props.streamUpload) {
      const uploaded = await props.streamUpload(asset);
      if (uploaded) change((latest) => ({ attachments: [...latest.attachments, uploaded] }));
      return;
    }
    if ((asset.size ?? 0) > MESSAGING_ATTACHMENT_MAX_BYTES) {
      Dialog.alert(gt`File too large`, gt`Files up to 10 MB can be sent from a phone.`);
      return;
    }
    const dataBase64 = await new File(asset.uri).base64();
    const uploaded = await props.onUpload({
      name: asset.name,
      mime: asset.mimeType ?? "application/octet-stream",
      dataBase64,
    });
    if (uploaded !== null) change((latest) => ({ attachments: [...latest.attachments, uploaded] }));
  };

  const send = async () => {
    if (!canSend) return;
    const outcome =
      active && draft.startsWith("/")
        ? await commands.run(draft, picked, attachments.length > 0)
        : { content: draft.trim() };
    if (typeof outcome === "boolean" && !outcome) return;
    const sent =
      typeof outcome === "boolean" ||
      (await props.onSend({
        content: outcome.content,
        ...(outcome.bot ? { bot: outcome.bot } : {}),
        groups:
          outcome.bot || props.editing
            ? {}
            : pingGroupMentionFields(pingGroupMentionsIn(draft, props.groups, picked)),
        attachments,
        mentions: draftMentions(draft, props.overview, on("mentions") || active ? picked : []),
        alsoToChannel: !props.repliesOnly && alsoToChannel,
        clientOperationId: operationId,
      }));
    if (!sent) return;
    reset();
  };
  const reset = () => {
    change({}, true);
    commands.select(null);
    selection.current = { start: 0, end: 0 };
    setForcedSelection(undefined);

    setOperationId(newClientOperationId());
  };

  const schedule = async (sendAt: number) => {
    if (!canSend || !channel || !canSchedule) return false;
    const { groupMention, userGroups } = pingGroupMentionFields(
      pingGroupMentionsIn(draft, props.groups, picked),
    );
    const mentions = draftMentions(draft, props.overview, picked);
    if (
      userGroups ||
      props.overview.people.some(
        (p) => p.bot && mentions.includes(p.pubkey) && !channel.members.includes(p.pubkey),
      )
    ) {
      Dialog.alert(gt`Send user group mentions now and invite bots before scheduling.`);
      return false;
    }
    const quote = props.replyingTo;
    const replyTo = quote && quote.id !== props.rootId ? quote.id : undefined;
    const content = quote
      ? formatQuoteReply(
          displayName(quote.author, props.overview.people),
          quote.content,
          draft.trim(),
        )
      : draft.trim();
    const saved = await save(
      scheduleMessage(newClientOperationId(), {
        groupId: channel.groupId,
        hostKey: props.overview.me,
        sendAt,
        content,
        attachments,
        mentions,
        ...(groupMention ? { groupMention } : {}),
        ...(props.rootId
          ? {
              rootId: props.rootId,
              alsoToChannel: !props.repliesOnly && alsoToChannel,
              ...(replyTo ? { replyTo } : {}),
            }
          : {}),
      }),
    );
    if (saved !== "saved") return false;
    reset();
    props.onCancelReply();
    Dialog.alert(gt`Message scheduled`, new Date(sendAt).toLocaleString());
    return true;
  };
  const complete = (text: string) => {
    replaceDraft({ text, selection: { start: text.length, end: text.length } });
    inputRef.current?.focus();
  };
  return (
    <View className="gap-2 px-4 py-2">
      {resolve ? (
        <View className="gap-1">
          <Text>{gt`This draft changed on another device.`}</Text>
          <View className="flex-row gap-2">
            <Button size="compact" label={gt`Keep mine`} onPress={() => resolve(true)} />
            <Button size="compact" label={gt`Use synced draft`} onPress={() => resolve(false)} />
          </View>
        </View>
      ) : null}
      {canSchedule && choosing ? <PingTime close={() => choose(false)} choose={schedule} /> : null}
      {props.editing ? null : commands.answers}
      {choices.length ? (
        <View>
          <ScrollView style={{ maxHeight: 154 }} keyboardShouldPersistTaps="handled">
            {choices.map((choice) => {
              const bot = commands.bots.find((b) => b.id === choice.id);
              return (
                <Pressable
                  key={choice.id}
                  accessibilityRole="button"
                  className="gap-1 border-b border-border-subtle py-2"
                  onPress={() => {
                    commands.select(bot?.id ?? null);
                    complete("/" + choice.name + " ");
                  }}
                >
                  <Text className="font-t3-medium">
                    /{choice.name} {m(choice.args)}{" "}
                    {bot ? " · " + displayName(bot.bot, props.overview.people) : ""}
                  </Text>
                  <Text numberOfLines={2} className="text-xs text-foreground-muted">
                    {m(choice.help)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
      {groupChoices.length || custom.length ? (
        <View>
          <ScrollView horizontal keyboardShouldPersistTaps="handled">
            {groupChoices.map((group) => (
              <Button
                key={group.handle}
                label={"@" + group.handle + " · " + group.count}
                size="compact"
                onPress={() => complete(completeMention(draft, group.handle))}
              />
            ))}
            {custom.map((item) => (
              <Button
                key={item.alias}
                label={item.emoji}
                size="compact"
                onPress={() => complete(draft.slice(0, draft.lastIndexOf(":")) + item.emoji + " ")}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}
      {props.editing === null ? null : (
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-muted">
            {gt`Editing. Others see the new text; your organization keeps the original.`}
          </Text>
          <Button label={gt`Cancel`} tone="text" size="compact" onPress={props.onCancelEdit} />
        </View>
      )}
      {props.replyingTo === null || props.editing !== null ? null : (
        <View className="flex-row items-center justify-between gap-2 rounded-xl border-l-2 border-primary bg-subtle px-3 py-1.5">
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="font-t3-semibold text-xs text-foreground">
              {gt`Replying to ${{ name: displayName(props.replyingTo.author, props.overview.people) }}`}
            </Text>
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {quoteExcerpt(props.replyingTo.content)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Cancel reply`}
            hitSlop={8}
            onPress={() => {
              props.onCancelReply();
              change({}, false, true);
            }}
            className="min-h-7 min-w-7 items-center justify-center rounded-full active:bg-background"
          >
            <Text className="text-xs text-foreground-muted">✕</Text>
          </Pressable>
        </View>
      )}
      {suggestions.length === 0 ? null : (
        <View className="flex-row flex-wrap gap-1">
          {suggestions.map((person) => (
            <Pressable
              key={person.pubkey}
              accessibilityRole="button"
              onPress={() => {
                if (on("mentions") || active)
                  change({ picked: [...picked.filter((p) => p.pubkey !== person.pubkey), person] });
                const completed = completeMention(draft, person.displayName);
                replaceDraft({
                  text: completed,
                  selection: { start: completed.length, end: completed.length },
                });
              }}
              className="rounded-full bg-subtle px-3 py-1 active:opacity-70"
            >
              <Text className="text-sm text-foreground">@{person.displayName}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {attachments.length === 0 ? null : (
        <View className="flex-row flex-wrap gap-1">
          {attachments.map((attachment) => (
            <Pressable
              key={attachment.sha256}
              accessibilityRole="button"
              accessibilityLabel={gt`Remove ${{ name: attachment.name }}`}
              onPress={() =>
                change({
                  attachments: attachments.filter((entry) => entry.sha256 !== attachment.sha256),
                })
              }
              className="rounded-lg border border-border-subtle px-2 py-1"
            >
              <Text className="text-xs text-foreground">📎 {attachment.name} ✕</Text>
            </Pressable>
          ))}
        </View>
      )}
      {props.inThread && !props.repliesOnly && props.editing === null ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: alsoToChannel }}
          onPress={() => change({ alsoToChannel: !alsoToChannel })}
          className="flex-row items-center gap-2"
        >
          <Text className="text-sm text-foreground-secondary">
            {alsoToChannel ? "☑" : "☐"}{" "}
            {props.directMessage ? gt`Also send to the conversation` : gt`Also send to the channel`}
          </Text>
        </Pressable>
      ) : null}
      <View className="flex-row items-end gap-2">
        <TextInput
          ref={inputRef}
          onFocus={() => {
            if (on("shortcuts")) props.onInputFocus(true);
          }}
          onBlur={() => props.onInputFocus(false)}
          autoFocus={route.params.focusComposer === true && props.editing === null}
          accessibilityLabel={gt`Message`}
          className="max-h-32 min-h-10 flex-1 rounded-2xl border border-border-subtle px-3 py-2 text-base text-foreground"
          multiline
          placeholder={props.inThread ? gt`Reply` : gt`Message`}
          value={draft}
          selection={forcedSelection}
          onSelectionChange={(event) => {
            selection.current = event.nativeEvent.selection;
            setForcedSelection(undefined);
          }}
          onChangeText={handleChangeText}
        />
        <Button
          label={props.editing === null ? gt`Send` : gt`Save`}
          size="compact"
          disabled={!canSend}
          loading={props.busy}
          onPress={() => void send()}
        />
      </View>
      {canSchedule && canSend && !(active && draft.startsWith("/")) ? (
        <Button label={gt`Schedule send`} size="compact" tone="text" onPress={() => choose(true)} />
      ) : null}
      <MessagingFormatBar
        canAttach={!props.confidential && props.editing === null}
        canMention={!props.confidential}
        onAttach={() => void attach()}
        onMention={triggerMention}
        onFormat={applyFormat}
      />
    </View>
  );
}
