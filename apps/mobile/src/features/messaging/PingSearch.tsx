import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  parsePingSearch,
  pingChoiceToken,
  pingSearchChoices,
  pingSuggestions,
  replacePingChips,
  replacePingDate,
  pingConversations,
  excerptAround,
  plainSnippet,
  highlightParts,
} from "@t3tools/client-runtime/state/ping-search";
import { localTimeInput } from "@t3tools/client-runtime/state/ping-later";
import { displayName } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { TeamRelayChatSearchHit } from "@t3tools/contracts/teamRelayChat";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, View, type TextInputInstance } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useAtomCommand } from "../../state/use-atom-command";
import { chatFailure, teamRelayEnvironment as relay } from "./messagingState";
import type { FindProps } from "./PingFindSheet";

type Page = { key: string; until?: number; seen?: ReadonlySet<string>; previous?: Page };
type Answer = {
  page: Page;
  hits: readonly TeamRelayChatSearchHit[];
  next?: number | undefined;
  partial?: boolean | undefined;
  scanned?: number | undefined;
  error?: string;
};
type DateFilter = "on" | "before" | "after";

export function initialSearch({ overview, groupId, initialQuery }: FindProps) {
  const choices = pingSearchChoices(overview);
  const current = choices.in.find((c) => c.id === groupId);
  return initialQuery || (current ? pingChoiceToken("in", choices.in, current) + " " : "");
}

export function PingSearch({
  environmentId,
  overview,
  text,
  set,
  open,
}: Pick<FindProps, "environmentId" | "overview"> & {
  text: string;
  set: (s: string) => void;
  open: (key: string, thread: string) => void;
}) {
  const gt = useGT();
  const input = useRef<TextInputInstance>(null);
  const choices = pingSearchChoices(overview);
  const parsed = parsePingSearch(text, choices);
  const [dateFilter, pick] = useState<DateFilter | null>(null);
  const [date, change] = useState(() => new Date());
  const [today] = useState(() => localTimeInput(Date.now()).slice(0, 10));
  const suggestions = pingSuggestions(text, choices, parsed.chips, today);
  const [answer, show] = useState<Answer | null>(null);
  const key = JSON.stringify(parsed.input);
  const [page, select] = useState<Page>({ key });
  if (key !== page.key) select({ key });
  const result = answer?.page === page ? answer : null;
  const run = useAtomCommand(relay.chatAction, { reportFailure: false });
  const request = useEffectEvent(async (signal: AbortSignal) => {
    if (!parsed.input) return;
    const search = page.until === undefined ? parsed.input : { ...parsed.input, until: page.until };
    const response = await run({ environmentId, input: { _tag: "search", search } }, { signal });
    if (signal.aborted) return;
    if (response._tag !== "Success") {
      show({
        page,
        hits: [],
        error: chatFailure(response, gt`Search failed.`) ?? gt`Search failed.`,
      });
      return;
    }
    const data = response.value;
    show({
      page,
      hits: (data.found ?? []).filter((hit) => !page.seen?.has(hit.message.id)),
      next: data.searchNextUntil,
      partial: data.searchPartial,
      scanned: data.searchScanned,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce relay searches and cancel stale responses when the page or query changes.
  useEffect(() => {
    if (page.key === "null") return;
    const controller = new AbortController();
    const timer = setTimeout(() => void request(controller.signal), 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [page]);
  const filters = [
    { id: "from:@", title: gt`From` },
    { id: "in:#", title: gt`In conversation` },
    { id: "on", title: gt`On date` },
    { id: "before", title: gt`Before date` },
    { id: "after", title: gt`After date` },
    { id: "has:file", title: gt`Has file` },
    { id: "has:link", title: gt`Has link` },
    { id: "has:reaction", title: gt`Has reaction` },
    { id: "is:thread", title: gt`In a thread` },
  ];
  const append = (token: string) => {
    set([text.trim(), token].filter(Boolean).join(" ") + (/[@#]$/u.test(token) ? "" : " "));
    input.current?.focus();
  };
  const apply = (value: Date) => {
    if (dateFilter)
      set(
        replacePingDate(
          text,
          parsed.chips,
          dateFilter,
          localTimeInput(value.getTime()).slice(0, 10),
        ),
      );
    pick(null);
  };
  const titles = new Map(pingConversations(overview).map((row) => [row.key, row.title]));
  return (
    <SheetScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-3 px-4">
      <View className="flex-row items-center gap-2">
        <AppTextInput
          ref={input}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          className="min-h-11 flex-1 rounded-xl bg-subtle px-3 text-foreground"
          placeholder={gt`Search messages`}
          accessibilityLabel={gt`Search messages`}
          value={text}
          onChangeText={set}
          returnKeyType="search"
        />
        <Menu
          actions={filters}
          onPressAction={({ nativeEvent: { event } }) => {
            if (event === "on" || event === "before" || event === "after") {
              input.current?.blur();
              pick(event);
            } else append(event);
          }}
        >
          <Pressable accessibilityRole="button" className="px-2 py-3">
            <Text className="font-t3-medium text-primary-text">{gt`Filters`}</Text>
          </Pressable>
        </Menu>
      </View>
      {dateFilter ? (
        <View>
          <DateTimePicker
            mode="date"
            display={Platform.OS === "ios" ? "spinner" : "default"}
            value={date}
            onDismiss={() => pick(null)}
            onValueChange={(_, value) => {
              change(value);
              if (Platform.OS === "android") apply(value);
            }}
          />
          {Platform.OS === "ios" ? (
            <View className="flex-row gap-2">
              <Button label={gt`Use date`} onPress={() => apply(date)} />
              <Button label={gt`Cancel`} onPress={() => pick(null)} />
            </View>
          ) : null}
        </View>
      ) : null}
      {suggestions.length ? (
        <View className="flex-row flex-wrap gap-1">
          {suggestions.map((item) => (
            <Button
              key={item.text}
              size="compact"
              label={item.label}
              onPress={() => {
                set(item.text);
                input.current?.focus();
              }}
            />
          ))}
        </View>
      ) : null}
      {parsed.chips.length ? (
        <View className="flex-row flex-wrap gap-2">
          {parsed.chips.map((c) => (
            <Pressable
              key={c.start}
              accessibilityRole="button"
              accessibilityLabel={gt`Remove ${{ filter: c.raw }}`}
              className="rounded-xl bg-subtle px-3 py-2"
              onPress={() => set(replacePingChips(text, [c]))}
            >
              <Text className={c.valid ? "text-primary-text" : "text-danger-foreground"}>
                {c.raw + "  ×"}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text className="text-xs text-foreground-muted">{gt`Confidential messages are excluded.`}</Text>
      {parsed.invalid ? (
        <Text className="text-danger-foreground">{gt`Check the filters, date range and search length.`}</Text>
      ) : null}
      {parsed.input && !result ? <ActivityIndicator /> : null}
      {result?.error ? (
        <>
          <Text className="text-danger-foreground">{result.error}</Text>
          <Button label={gt`Try again`} onPress={() => select({ ...page })} />
        </>
      ) : result?.partial ? (
        <Text accessibilityLiveRegion="polite">
          {result.scanned && !result.hits.length
            ? gt`No matches in the ${{ count: result.scanned }} messages checked. Results may be incomplete.`
            : gt`Partial results. Older messages or reactions may be missing.`}
        </Text>
      ) : result?.hits.length === 0 ? (
        <Text>{gt`No matching messages.`}</Text>
      ) : null}
      {result?.hits.map(({ groupId, message }) => (
        <Pressable
          key={message.id}
          accessibilityRole="button"
          className="gap-1 border-b border-border-subtle py-2"
          onPress={() => open("g:" + groupId, message.rootId ?? message.id)}
        >
          <Text className="font-t3-medium text-primary-text">
            {displayName(message.author, overview.people)} ·{" "}
            {titles.get("g:" + groupId) ?? gt`Conversation`}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {new Date(message.createdAt * 1000).toLocaleString()}
          </Text>
          <Text numberOfLines={4}>
            {highlightParts(
              excerptAround(
                plainSnippet(message.content) ||
                  message.attachments.map((a) => a.name).join(", ") ||
                  gt`Attachment`,
                parsed.query,
                28,
                60,
              ),
              parsed.query,
            ).map((part, i) =>
              part.match ? (
                // oxlint-disable-next-line react/no-array-index-key -- Static fragments of this message, with repeated matches.
                <Text key={i} className="font-t3-bold bg-warning/25">
                  {part.text}
                </Text>
              ) : (
                part.text
              ),
            )}
          </Text>
        </Pressable>
      ))}
      <View className="flex-row flex-wrap gap-2">
        {page.previous ? (
          <Button
            label={gt`Newer results`}
            onPress={() => {
              if (page.previous) select(page.previous);
            }}
          />
        ) : null}
        {result?.next !== undefined ? (
          <Button
            label={gt`Search older`}
            onPress={() => {
              if (result.next === undefined) return;
              const seen = new Set(
                result.hits
                  .filter((h) => h.message.createdAt === result.next)
                  .map((h) => h.message.id),
              );
              select({ key, previous: page, until: result.next, seen });
            }}
          />
        ) : null}
      </View>
    </SheetScrollView>
  );
}
