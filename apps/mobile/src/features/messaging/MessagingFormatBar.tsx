import type { MessagingFormatAction } from "@t3tools/client-runtime/state/team-relay-messaging-formatting";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/**
 * Compact Slack-style formatting and insert bar for the Ping composer.
 * Sits directly under the input row above the keyboard.
 */
export function MessagingFormatBar(props: {
  readonly canAttach: boolean;
  readonly canMention: boolean;
  readonly onAttach: () => void;
  readonly onMention: () => void;
  readonly onFormat: (action: MessagingFormatAction) => void;
}) {
  const gt = useGT();
  const actions: ReadonlyArray<{
    readonly id: MessagingFormatAction;
    readonly glyph: string;
    readonly label: string;
    readonly textClassName?: string;
  }> = [
    { id: "bold", glyph: "B", label: gt`Bold`, textClassName: "font-t3-bold" },
    { id: "italic", glyph: "I", label: gt`Italic`, textClassName: "italic" },
    { id: "strike", glyph: "S", label: gt`Strikethrough`, textClassName: "line-through" },
    { id: "code", glyph: "</>", label: gt`Inline code`, textClassName: "font-mono text-xs" },
    { id: "link", glyph: "🔗", label: gt`Insert link` },
    { id: "bulletList", glyph: "•", label: gt`Bulleted list` },
    { id: "numberedList", glyph: "1.", label: gt`Numbered list`, textClassName: "text-xs" },
    { id: "codeBlock", glyph: "{ }", label: gt`Code block`, textClassName: "font-mono text-xs" },
  ];

  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="flex-row items-center gap-1"
    >
      {props.canAttach ? (
        <FormatPill label={gt`Attach a file`} glyph="+" onPress={props.onAttach} />
      ) : null}
      {props.canMention ? (
        <FormatPill label={gt`Mention someone`} glyph="@" onPress={props.onMention} />
      ) : null}
      {props.canAttach || props.canMention ? (
        <View className="mx-1 h-4 w-px bg-border-subtle" />
      ) : null}
      {actions.map((action) => (
        <FormatPill
          key={action.id}
          label={action.label}
          glyph={action.glyph}
          textClassName={action.textClassName}
          onPress={() => props.onFormat(action.id)}
        />
      ))}
    </ScrollView>
  );
}

function FormatPill(props: {
  readonly label: string;
  readonly glyph: string;
  readonly textClassName?: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="min-h-8 min-w-8 items-center justify-center rounded-lg px-2 py-1 active:bg-subtle"
    >
      <Text className={cn("text-sm text-foreground-secondary", props.textClassName)}>
        {props.glyph}
      </Text>
    </Pressable>
  );
}
