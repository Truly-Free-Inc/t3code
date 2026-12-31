import { useAtomValue } from "@effect/atom-react";
import { filterPingFiles } from "@t3tools/client-runtime/state/ping-files";
import { localTimeInput } from "@t3tools/client-runtime/state/ping-later";
import {
  parsePingSearch,
  pingChoiceLabels,
  pingChoiceToken,
  pingSearchChoices,
  pingSuggestions,
  replacePingChips,
} from "@t3tools/client-runtime/state/ping-search";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  teamRelayFailure,
  type TeamRelayLiveState,
} from "@t3tools/client-runtime/state/team-relay";
import { displayName, messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingFileEntry, PingFilesListResult } from "@t3tools/contracts/pingFiles";
import type {
  TeamRelayChatOverview,
  TeamRelayChatSearchHit,
} from "@t3tools/contracts/teamRelayChat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pickDate } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment, useTruSphereCards } from "./messagingState.ts";
import { PingAvatar } from "./PingAvatar.tsx";
import { PingDirectoryPeopleList } from "./PingDirectoryView.tsx";

type SearchTab = "messages" | "files" | "people";
type DateFilterKey = "on" | "after" | "before";

interface SearchPage {
  readonly key: string;
  readonly previous?: SearchPage;
  readonly until?: number;
  readonly seen?: ReadonlySet<string>;
}

interface SearchAnswer {
  readonly page: SearchPage;
  readonly hits: ReadonlyArray<TeamRelayChatSearchHit>;
  readonly next?: number;
  readonly partial?: boolean;
  readonly scanned?: number;
  readonly error?: string;
}

/** Computes the initial Ping search input when opening Search from a conversation or `/search`. */
export function initialPingSearchQuery(input: {
  readonly overview: TeamRelayChatOverview;
  readonly currentGroupId?: string | null;
  readonly initialQuery?: string;
}): string {
  if (input.initialQuery) return input.initialQuery;
  if (!input.currentGroupId) return "";
  const choices = pingSearchChoices(input.overview);
  const current = choices.in.find((candidate) => candidate.id === input.currentGroupId);
  return current ? `${pingChoiceToken("in", choices.in, current)} ` : "";
}

function channelLabel(groupId: string, overview: TeamRelayChatOverview): string {
  const channel = overview.channels.find((candidate) => candidate.groupId === groupId);
  if (!channel) return groupId;
  if (channel.kind === "dm") {
    const names = channel.members
      .filter((member) => member !== overview.me)
      .map((member) => displayName(member, overview.people));
    return names.length > 0 ? names.join(", ") : channel.name;
  }
  return channel.kind === "private" ? `🔒 ${channel.name}` : `#${channel.name}`;
}

function formatHitTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Full Ping search panel with shared filter parser (`from:`, `in:`, `on:`, `after:`, `before:`,
 * `has:`, `is:thread`), native date picker, suggestions, removable chips, partial-scan notices,
 * "Search older" paging, plus Files and People tabs (flag `search`).
 */
export function PingSearchView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly filesOn: boolean;
  readonly currentGroupId?: string | null;
  readonly initialQuery?: string;
  readonly onOpenMessage: (conversationKey: string, messageId?: string, thread?: string) => void;
  readonly onClose: () => void;
}) {
  const {
    environmentId,
    overview,
    live,
    filesOn,
    currentGroupId,
    initialQuery,
    onOpenMessage,
    onClose,
  } = props;
  const m = useMessages();
  const theme = useTheme();
  const allowed = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const cards = useTruSphereCards(environmentId, overview.people);
  const avatarOf = messageAvatars(overview.people, cards);
  const choices = pingSearchChoices(overview);
  const fromLabels = pingChoiceLabels(choices.from);
  const inLabels = pingChoiceLabels(choices.in);

  const [selectedTab, setSelectedTab] = useState<SearchTab>("messages");
  const tab: SearchTab = selectedTab === "files" && !filesOn ? "messages" : selectedTab;
  const [text, setText] = useState(() =>
    initialPingSearchQuery({ overview, currentGroupId, initialQuery }),
  );
  const [inputKey, setInputKey] = useState(0);
  const [plain, setPlain] = useState("");
  const [plainKey, setPlainKey] = useState(0);
  const [today] = useState(() => localTimeInput(Date.now()).slice(0, 10));

  const parsed = parsePingSearch(text, choices);
  const search = allowed && tab === "messages" ? parsed.input : null;
  const key = JSON.stringify(search);
  const [page, setPage] = useState<SearchPage>({ key });
  if (page.key !== key) setPage({ key });
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const result = answer?.page === page ? answer : null;

  const setTextFromControl = (next: string) => {
    setText(next);
    setInputKey((current) => current + 1);
  };

  const runSearch = useEffectEvent(async (signal: AbortSignal) => {
    if (!search) return;
    const until = page.until;
    const response = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      {
        environmentId,
        input: { _tag: "search", search: until === undefined ? search : { ...search, until } },
      },
      { reportFailure: false, signal },
    );
    if (signal.aborted) return;
    if (response._tag !== "Success") {
      setAnswer({
        page,
        hits: [],
        error: teamRelayFailure(squashAtomCommandFailure(response)) ?? m(msg("Search failed.")),
      });
      return;
    }
    const data = response.value;
    setAnswer({
      page,
      hits: (data.found ?? []).filter((hit) => !page.seen?.has(hit.message.id)),
      partial: data.searchPartial === true,
      ...(data.searchNextUntil !== undefined ? { next: data.searchNextUntil } : {}),
      ...(data.searchScanned !== undefined ? { scanned: data.searchScanned } : {}),
    });
  });

  // Debounce relay search queries and abort stale results on edit or close.
  useEffect(() => {
    if (page.key === "null") return;
    const controller = new AbortController();
    const timer = setTimeout(() => void runSearch(controller.signal), 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [page]);

  const pickDateFilter = async (dateKey: DateFilterKey, label: string) => {
    const existing = parsed.chips.find((chip) => chip.key === dateKey && chip.valid)?.value;
    const initial = existing ? new Date(`${existing}T12:00:00`) : new Date();
    const iso = await pickDate({
      title: label,
      confirmText: m(msg("Apply")),
      initial: Number.isFinite(initial.getTime()) ? initial : new Date(),
      minimum: new Date(2000, 0, 1),
    });
    if (!iso) return;
    const day = localTimeInput(Date.parse(iso)).slice(0, 10);
    const conflictChips = parsed.chips.filter(
      (chip) =>
        chip.key === dateKey ||
        chip.key === "on" ||
        (dateKey === "on" && (chip.key === "before" || chip.key === "after")),
    );
    setTextFromControl(replacePingChips(text, conflictChips, `${dateKey}:${day}`));
  };

  const suggestions = tab === "messages" ? pingSuggestions(text, choices, parsed.chips, today) : [];
  const tabs: ReadonlyArray<{ readonly value: SearchTab; readonly label: string }> = [
    { value: "messages", label: m(msg("Messages")) },
    ...(filesOn ? [{ value: "files" as const, label: m(msg("Files")) }] : []),
    { value: "people", label: m(msg("People")) },
  ];

  const activeFrom = parsed.chips.find((chip) => chip.key === "from" && chip.valid)?.value ?? "";
  const activeIn = parsed.chips.find((chip) => chip.key === "in" && chip.valid)?.value ?? "";

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Search Ping")) }}
        actions={{
          items: [{ id: "close", title: m(msg("Done")), systemImage: "xmark" }],
          onSelect: onClose,
        }}
      />
      <ScrollPage gap={12} paddingTop={12} paddingBottom={24} paddingHorizontal={16}>
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {m(msg("Search conversations you can read. Confidential DMs are excluded."))}
        </Text>

        <SegmentedControl
          compact
          options={tabs}
          selected={tab}
          onSelect={(next) => {
            if (tab === "messages" && next !== "messages") {
              setPlain(parsed.query);
              setPlainKey((current) => current + 1);
            }
            setSelectedTab(next);
          }}
        />

        {tab === "messages" ? (
          <TextInput
            key={inputKey}
            defaultValue={text}
            placeholder={m(msg("Search messages or type from:, in: or has:"))}
            onTextChanged={(ev) => setText(ev.text)}
            layout={{ minHeight: 40 }}
          />
        ) : (
          <TextInput
            key={plainKey}
            defaultValue={plain}
            placeholder={
              tab === "files" ? m(msg("Search files by name")) : m(msg("Search people"))
            }
            onTextChanged={(ev) => setPlain(ev.text)}
            layout={{ minHeight: 40 }}
          />
        )}

        {!allowed ? (
          <ListMessage
            icon="magnifyingglass"
            title={m(msg("You don't have permission to search Ping on this computer."))}
            detail=""
          />
        ) : tab === "people" ? (
          <PingDirectoryPeopleList
            environmentId={environmentId}
            overview={overview}
            live={live}
            query={plain}
            showFilters={false}
            onOpenConversation={(conversationKey) => {
              onClose();
              onOpenMessage(conversationKey);
            }}
          />
        ) : tab === "files" ? (
          <SearchFilesTab
            environmentId={environmentId}
            overview={overview}
            query={plain}
            onOpenFile={(groupId, messageId) => {
              onClose();
              onOpenMessage(`g:${groupId}`, messageId);
            }}
          />
        ) : (
          <View layout={{ gap: 10 }}>
            {suggestions.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {suggestions.map((suggestion) => (
                  <Button
                    key={suggestion.text}
                    compact
                    label={suggestion.label}
                    onPress={() => setTextFromControl(suggestion.text)}
                  />
                ))}
              </View>
            ) : null}

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                style={{ background: theme.subtle, cornerRadius: 12 }}
              >
                <Text fontSize={13} color={theme.foreground}>
                  {`${activeFrom ? `${m(msg("From"))}: ${fromLabels.get(activeFrom) ?? activeFrom}` : `${m(msg("From"))}: ${m(msg("Anyone"))}`} ▾`}
                </Text>
                <MenuOverlay
                  accessibilityTitle={m(msg("From"))}
                  items={[
                    { id: "", title: m(msg("Anyone")), group: "", on: activeFrom === "" },
                    ...choices.from.map((choice) => ({
                      id: choice.id,
                      title: fromLabels.get(choice.id) ?? choice.name,
                      group: "",
                      on: activeFrom === choice.id,
                    })),
                  ]}
                  onSelect={(id) => {
                    const picked = choices.from.find((candidate) => candidate.id === id);
                    setTextFromControl(
                      replacePingChips(
                        text,
                        parsed.chips.filter((chip) => chip.key === "from"),
                        picked ? pingChoiceToken("from", choices.from, picked) : "",
                      ),
                    );
                  }}
                />
              </View>

              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                style={{ background: theme.subtle, cornerRadius: 12 }}
              >
                <Text fontSize={13} color={theme.foreground}>
                  {`${activeIn ? `${m(msg("In"))}: ${inLabels.get(activeIn) ?? activeIn}` : `${m(msg("In"))}: ${m(msg("Everywhere"))}`} ▾`}
                </Text>
                <MenuOverlay
                  accessibilityTitle={m(msg("In"))}
                  items={[
                    { id: "", title: m(msg("Everywhere")), group: "", on: activeIn === "" },
                    ...choices.in.map((choice) => ({
                      id: choice.id,
                      title: inLabels.get(choice.id) ?? choice.name,
                      group: "",
                      on: activeIn === choice.id,
                    })),
                  ]}
                  onSelect={(id) => {
                    const picked = choices.in.find((candidate) => candidate.id === id);
                    setTextFromControl(
                      replacePingChips(
                        text,
                        parsed.chips.filter((chip) => chip.key === "in"),
                        picked ? pingChoiceToken("in", choices.in, picked) : "",
                      ),
                    );
                  }}
                />
              </View>

              {(
                [
                  ["on", m(msg("On"))],
                  ["after", m(msg("After"))],
                  ["before", m(msg("Before"))],
                ] as const
              ).map(([dateKey, label]) => {
                const value = parsed.chips.find((chip) => chip.key === dateKey)?.value;
                return (
                  <Button
                    key={dateKey}
                    compact
                    label={value ? `${label}: ${value}` : label}
                    onPress={() => void pickDateFilter(dateKey, label)}
                  />
                );
              })}
            </View>

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {(
                [
                  ["has:file", m(msg("Has file"))],
                  ["has:link", m(msg("Has link"))],
                  ["has:reaction", m(msg("Has reaction"))],
                  ["is:thread", m(msg("Thread replies"))],
                ] as const
              ).map(([token, label]) => {
                const matching = parsed.chips.filter((chip) => chip.raw.toLowerCase() === token);
                return (
                  <Button
                    key={token}
                    compact
                    tone={matching.length > 0 ? "primary" : "secondary"}
                    label={label}
                    onPress={() =>
                      setTextFromControl(
                        replacePingChips(text, matching, matching.length > 0 ? "" : token),
                      )
                    }
                  />
                );
              })}
            </View>

            {parsed.chips.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {parsed.chips.map((chip) => (
                  <Pressable
                    key={`${chip.start}:${chip.raw}`}
                    onPress={() => setTextFromControl(replacePingChips(text, [chip]))}
                    layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
                    style={{
                      background: chip.valid ? theme.subtle : theme.warningBackground,
                      cornerRadius: 10,
                    }}
                  >
                    <Text
                      fontSize={12}
                      color={chip.valid ? theme.foreground : theme.danger}
                      numberOfLines={1}
                    >
                      {`${chip.raw} ✕`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {parsed.invalid ? (
              <Text fontSize={13} color={theme.danger} numberOfLines={0}>
                {parsed.query.length > 256
                  ? m(msg("Search for up to 256 characters."))
                  : m(
                      msg(
                        "Check the highlighted filters and date range. Use YYYY-MM-DD for dates.",
                      ),
                    )}
              </Text>
            ) : null}

            {search && !result ? (
              <Text fontSize={14} color={theme.muted}>
                {m(msg("Searching…"))}
              </Text>
            ) : null}

            {result?.error ? (
              <View layout={{ gap: 8 }}>
                <Text fontSize={14} color={theme.danger} numberOfLines={0}>
                  {result.error}
                </Text>
                <Button
                  compact
                  label={m(msg("Try again"))}
                  onPress={() => setPage({ ...page })}
                />
              </View>
            ) : result?.partial ? (
              <Text fontSize={13} color={theme.muted} numberOfLines={0}>
                {result.hits.length > 0
                  ? m(msg("Partial results. Older messages or reactions may be missing."))
                  : result.scanned && !page.previous
                    ? m(
                        msg`Nothing in the newest ${{ count: result.scanned }} messages checked. Results may be incomplete.`,
                      )
                    : m(
                        msg(
                          "No matches in the messages checked on this page. Results may be incomplete.",
                        ),
                      )}
              </Text>
            ) : result?.hits.length === 0 ? (
              <Text fontSize={14} color={theme.muted}>
                {page.previous ? m(msg("No more matching messages.")) : m(msg("No matching messages."))}
              </Text>
            ) : null}

            {result && result.hits.length > 0 ? (
              <GroupedSection>
                {result.hits.map((hit) => {
                  const preview =
                    hit.message.content ||
                    hit.message.attachments.map((file) => file.name).join(", ");
                  return (
                    <Pressable
                      key={`${hit.groupId}:${hit.message.id}`}
                      onPress={() => {
                        onClose();
                        onOpenMessage(
                          `g:${hit.groupId}`,
                          hit.message.id,
                          hit.message.rootId && !hit.message.alsoToChannel
                            ? hit.message.rootId
                            : undefined,
                        );
                      }}
                      layout={{
                        flexDirection: "row",
                        alignItems: "flex-start",
                        padding: 10,
                        gap: 10,
                      }}
                    >
                      <PingAvatar avatar={avatarOf(hit.message.author)} size={28} />
                      <View layout={{ flex: 1, gap: 2 }}>
                        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text
                            fontSize={14}
                            fontWeight="semibold"
                            color={theme.foreground}
                            numberOfLines={1}
                            layout={{ flex: 1 }}
                          >
                            {`${displayName(hit.message.author, overview.people)} · ${channelLabel(hit.groupId, overview)}`}
                          </Text>
                          <Text fontSize={11} color={theme.muted}>
                            {formatHitTime(hit.message.createdAt)}
                          </Text>
                        </View>
                        <Text fontSize={14} color={theme.secondary} numberOfLines={3}>
                          {preview}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </GroupedSection>
            ) : null}

            {page.previous || result?.next !== undefined ? (
              <View layout={{ flexDirection: "row", gap: 8 }}>
                {page.previous ? (
                  <Button
                    compact
                    label={m(msg("Newer results"))}
                    onPress={() => {
                      if (page.previous) setPage(page.previous);
                    }}
                  />
                ) : null}
                {result?.next !== undefined ? (
                  <Button
                    compact
                    label={m(msg("Search older"))}
                    onPress={() => {
                      const nextUntil = result.next;
                      if (nextUntil === undefined) return;
                      const seen = new Set(
                        result.hits
                          .filter((hit) => hit.message.createdAt === nextUntil)
                          .map((hit) => hit.message.id),
                      );
                      setPage({ key, previous: page, until: nextUntil, seen });
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        )}
      </ScrollPage>
    </View>
  );
}

function SearchFilesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly query: string;
  readonly onOpenFile: (groupId: string, messageId: string) => void;
}) {
  const { environmentId, overview, query, onOpenFile } = props;
  const m = useMessages();
  const theme = useTheme();
  const filesResult = useAtomValue(
    teamRelayEnvironment.pingFilesList({ environmentId, input: {} }),
  );
  const firstPage = AsyncResult.getOrElse(filesResult, () => null);
  const [older, setOlder] = useState<ReadonlyArray<PingFilesListResult>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  if (filesResult._tag === "Failure" && !firstPage) {
    return (
      <Text fontSize={14} color={theme.danger} numberOfLines={0}>
        {formatQueryError(filesResult.cause, m)}
      </Text>
    );
  }
  if (!firstPage) {
    return (
      <Text fontSize={14} color={theme.muted}>
        {m(msg("Searching…"))}
      </Text>
    );
  }

  const last = older.at(-1) ?? firstPage;
  const deduped = new Map<string, PingFileEntry>();
  for (const file of filterPingFiles(
    [firstPage, ...older].flatMap((entry) => entry.files),
    { query },
    overview.people,
  )) {
    const fileKey = `${file.groupId}:${file.messageId}:${file.sha256}`;
    if (!deduped.has(fileKey)) deduped.set(fileKey, file);
  }
  const unique = [...deduped.values()];

  const loadOlder = async () => {
    if (last.nextBefore === undefined || loading) return;
    setLoading(true);
    setError(null);
    const response = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingFilesPage,
      {
        environmentId,
        input: {
          before: last.nextBefore,
          ...(last.scannedCursor ? { scannedCursor: last.scannedCursor } : {}),
        },
      },
      { reportFailure: false },
    );
    setLoading(false);
    if (response._tag === "Success") setOlder((current) => [...current, response.value]);
    else {
      setError(
        teamRelayFailure(squashAtomCommandFailure(response)) ?? m(msg("Could not load older files.")),
      );
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      {last.hasMore ? (
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {unique.length > 0
            ? m(msg("Partial results. Older files may be missing."))
            : m(msg("No matching files in the messages checked. Older files may be missing."))}
        </Text>
      ) : unique.length === 0 ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("No matching files."))}
        </Text>
      ) : null}

      {unique.length > 0 ? (
        <GroupedSection>
          {unique.slice(0, limit).map((file) => (
            <Pressable
              key={`${file.groupId}:${file.messageId}:${file.sha256}`}
              onPress={() => onOpenFile(file.groupId, file.messageId)}
              layout={{ padding: 10, gap: 2 }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
                {`📎 ${file.name}`}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {`${channelLabel(file.groupId, overview)} · ${displayName(file.author, overview.people)}`}
              </Text>
            </Pressable>
          ))}
        </GroupedSection>
      ) : null}

      {error ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      ) : null}

      {unique.length > limit ? (
        <Button
          compact
          label={m(msg("Show more files"))}
          onPress={() => setLimit((current) => current + 50)}
        />
      ) : last.hasMore && last.nextBefore !== undefined ? (
        <Button
          compact
          label={loading ? m(msg("Searching…")) : m(msg("Search older"))}
          disabled={loading}
          onPress={() => void loadOlder()}
        />
      ) : null}
    </View>
  );
}
