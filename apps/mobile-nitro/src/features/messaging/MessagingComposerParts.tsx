import type { PingCommand } from "@t3tools/client-runtime/state/ping-commands";
import type { PingGroupTarget } from "@t3tools/client-runtime/state/ping-mentions";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { MessagingFormatAction } from "@t3tools/client-runtime/state/team-relay-messaging-formatting";
import { nextTypingExpiry, typingPeople } from "@t3tools/client-runtime/state/team-relay-presence";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingEmoji } from "@t3tools/contracts/pingAdmin";
import type { TeamRelayChatOverview, TeamRelayChatPerson } from "@t3tools/contracts/teamRelayChat";
import { msg, part, plural } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { PingEmojiGlyphView } from "./PingCustomEmoji.tsx";

/** Bold, italic, strikethrough and code block have no Android icon in this app, so they are drawn. */
const FORMAT_BUTTONS: ReadonlyArray<
  { readonly id: MessagingFormatAction } & ({ readonly glyph: string } | { readonly icon: string })
> = [
  { id: "bold", glyph: "B" },
  { id: "italic", glyph: "I" },
  { id: "strike", glyph: "S" },
  { id: "code", icon: "chevron.left.forwardslash.chevron.right" },
  { id: "link", icon: "link" },
  { id: "bulletList", icon: "list.bullet" },
  { id: "numberedList", icon: "list.number" },
  { id: "codeBlock", glyph: "{ }" },
];

export function FormatRow(props: {
  readonly canMention: boolean;
  readonly onMention: () => void;
  readonly onFormat: (action: MessagingFormatAction) => void;
  readonly onAttach?: ((source: "media" | "document") => void) | undefined;
  readonly uploading?: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
      {props.onAttach ? (
        <View
          layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4 }}
          style={{ background: theme.subtle, cornerRadius: 8, opacity: props.uploading ? 0.5 : 1 }}
        >
          <Icon name="paperclip" size={15} color={theme.secondary} />
          <MenuOverlay
            accessibilityTitle={m(msg("Attach file"))}
            items={[
              { id: "media", title: m(msg("Photo or video")), group: "", on: false },
              { id: "document", title: m(msg("Choose file")), group: "", on: false },
            ]}
            onSelect={(id) => {
              if (!props.uploading) props.onAttach?.(id === "media" ? "media" : "document");
            }}
          />
        </View>
      ) : null}
      {props.canMention ? (
        <Pressable
          onPress={props.onMention}
          layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4 }}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          <Text fontSize={13} color={theme.secondary}>
            {"@"}
          </Text>
        </Pressable>
      ) : null}
      {FORMAT_BUTTONS.map((item) => (
        <Pressable
          key={item.id}
          onPress={() => props.onFormat(item.id)}
          layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4 }}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          {"icon" in item ? (
            <Icon name={item.icon} size={15} color={theme.secondary} />
          ) : (
            <Text
              fontSize={13}
              fontWeight={item.id === "bold" ? "semibold" : "regular"}
              color={theme.secondary}
            >
              {item.glyph}
            </Text>
          )}
        </Pressable>
      ))}
    </View>
  );
}

export type ComposerBotCommand = {
  readonly id: string;
  readonly bot: string;
  readonly name: string;
  readonly args: string;
  readonly help: string;
};

/** Slash command menu shown above the composer when typing `/...`. */
export function SlashCommandSuggestions(props: {
  readonly commands: ReadonlyArray<PingCommand>;
  readonly botCommands: ReadonlyArray<ComposerBotCommand>;
  readonly overview: TeamRelayChatOverview;
  readonly onPickCommand: (command: PingCommand) => void;
  readonly onPickBotCommand: (command: ComposerBotCommand) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  if (props.commands.length === 0 && props.botCommands.length === 0) return null;
  return (
    <View layout={{ gap: 4 }}>
      {props.commands.slice(0, 6).map((command) => (
        <Pressable
          key={command.id}
          onPress={() => props.onPickCommand(command)}
          layout={{ paddingHorizontal: 10, paddingVertical: 6, gap: 2 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {`/${command.name}${command.args ? ` ${m(command.args)}` : ""}`}
          </Text>
          <Text fontSize={12} color={theme.muted} numberOfLines={1}>
            {m(command.help)}
          </Text>
        </Pressable>
      ))}
      {props.botCommands.slice(0, 6).map((command) => (
        <Pressable
          key={command.id}
          onPress={() => props.onPickBotCommand(command)}
          layout={{ paddingHorizontal: 10, paddingVertical: 6, gap: 2 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {`/${command.name}${command.args ? ` ${command.args}` : ""} · ${displayName(command.bot, props.overview.people)}`}
          </Text>
          <Text fontSize={12} color={theme.muted} numberOfLines={1}>
            {command.help}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Combined person and group mention suggestions shown above the composer when typing `@...`. */
export function MentionSuggestionsRow(props: {
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
  readonly groups: ReadonlyArray<PingGroupTarget>;
  readonly onPickPerson: (person: TeamRelayChatPerson) => void;
  readonly onPickGroup: (target: PingGroupTarget) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  if (props.people.length === 0 && props.groups.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {props.people.map((person) => (
        <Pressable
          key={person.pubkey}
          onPress={() => props.onPickPerson(person)}
          layout={{ paddingHorizontal: 10, paddingVertical: 4 }}
          style={{ background: theme.subtle, cornerRadius: 14 }}
        >
          <Text fontSize={14} color={theme.foreground}>
            {`@${person.displayName}`}
          </Text>
        </Pressable>
      ))}
      {props.groups.map((target) => (
        <Pressable
          key={target.kind === "everyone" ? `all:${target.handle}` : `grp:${target.id}`}
          onPress={() => props.onPickGroup(target)}
          layout={{ paddingHorizontal: 10, paddingVertical: 4 }}
          style={{ background: theme.subtle, cornerRadius: 14 }}
        >
          <Text fontSize={14} color={theme.primary}>
            {`@${target.handle} · ${m(
              msg`${plural(
                { count: target.count },
                {
                  one: part`${{ count: target.count }} person`,
                  other: part`${{ count: target.count }} people`,
                },
              )}`,
            )}`}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Custom and standard emoji shortcode suggestions shown above the composer when typing `:...`. */
export function EmojiShortcodeSuggestionsRow(props: {
  readonly environmentId: EnvironmentId;
  readonly matches: ReadonlyArray<{ readonly alias: string; readonly emoji: string }>;
  readonly catalog: ReadonlyMap<string, PingEmoji>;
  readonly onPick: (emoji: string) => void;
}) {
  const theme = useTheme();
  if (props.matches.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {props.matches.map((match) => (
        <Pressable
          key={match.alias}
          onPress={() => props.onPick(match.emoji)}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 4,
          }}
          style={{ background: theme.subtle, cornerRadius: 14 }}
        >
          <PingEmojiGlyphView
            environmentId={props.environmentId}
            text={match.emoji}
            catalog={props.catalog}
            size={16}
          />
          <Text fontSize={13} color={theme.foreground}>
            {`:${match.alias}:`}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function TypingStrip(props: {
  readonly live: TeamRelayLiveState | null;
  readonly overview: TeamRelayChatOverview;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const next = nextTypingExpiry(props.live?.typing, now);
  // Each typer lapses a few seconds after their last keystroke arrived.
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);

  const typers = typingPeople(props.live?.typing, props.overview.people, props.overview.me, now);
  if (typers.length === 0) return null;
  const name = (index: number) => displayName(typers[index]!, props.overview.people);
  const label =
    typers.length === 1
      ? m(msg`${{ name: name(0) }} is typing…`)
      : typers.length === 2
        ? m(msg`${{ first: name(0) }} and ${{ second: name(1) }} are typing…`)
        : m(
            msg`${plural(
              { count: typers.length },
              {
                one: part`${{ count: typers.length }} person is typing…`,
                other: part`${{ count: typers.length }} people are typing…`,
              },
            )}`,
          );

  return (
    <View layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 4, paddingBottom: 4 }}>
      <Text fontSize={12} color={theme.muted}>
        {label}
      </Text>
    </View>
  );
}
