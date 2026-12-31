import { PingNotificationSheet, usePingQuietLabel } from "./PingNotificationSettings";
import { PingFindSheet, type FindView } from "./PingFindSheet";
import { PingDrafts } from "./PingDrafts";
import { draftDestination } from "@t3tools/client-runtime/state/ping-drafts";
import { PingLater } from "./PingLater";
import { usePingMessages } from "./usePingMessages";
import * as Dialog from "../../components/ui/Dialog";
import { usePingKeys } from "./PingKeys";
import { PingFiles, useFileMessage } from "./PingFiles";
import { useAtomValue } from "@effect/atom-react";
import { Menu } from "../../components/ui/Menu";
import {
  saveSection,
  pingActivity,
  mobilePingList,
  type SectionEdit,
  type PingMenuChoice,
} from "@t3tools/client-runtime/state/ping-sidebar";
import { phoneSections, phoneInboxRows } from "@t3tools/client-runtime/state/ping-mobile-sidebar";
import { PingInbox } from "./PingInbox";
import { usePingSidebar } from "./usePingSidebar";
import { PingSidebarOptions, useRowOrder } from "./PingSidebarOptions";
import {
  pingInbox,
  pingRecipients,
  type PingRecipient,
  type PingRow,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import { AppBar } from "../../components/ui/AppBar";
import { usePresenceClock } from "./MessagingConversationHeader";
import { usePlacesButton } from "../layout/workspace/PlacesButton";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation, StackActions, type StaticScreenProps } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { type ReactElement, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text, AppTextInput, PLAIN_INPUT_CLASS_NAME } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { ScreenEmptyState } from "../../components/ui/ScreenEmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { TruSphereSignInButton } from "../cloud/TruSphereSignInButton";
import { useCloudAccount } from "../cloud/useCloudAccount";
import { openAccount } from "../layout/account-presentation";
import { flipSavedMessage } from "./messagingPrefsStore";
import {
  chatFailure,
  teamRelayEnvironment,
  useMessagingEnvironmentId,
  usePingFeatures,
  useTruSphereCards,
} from "./messagingState";
import { PingAvatar } from "./PingAvatar";

/** The Messaging tab: every channel and DM on this server's relay. */
export function MessagingScreen() {
  const environmentId = useMessagingEnvironmentId();
  const gt = useGT();
  const leading = usePlacesButton();
  if (environmentId === null) {
    return (
      <>
        <AppBar title={gt`Ping`} leading={leading} />
        <MessagingEmpty />
      </>
    );
  }
  return <ConversationList key={environmentId} environmentId={environmentId} />;
}

function MessagingEmpty() {
  const { mode, isSignedIn } = useCloudAccount();
  const gt = useGT();
  if (mode === "team-relay" && !isSignedIn) {
    return (
      <ScreenEmptyState
        title={gt`Sign in to see your messages`}
        detail={gt`Sign in with TruSphere to view your channels, direct messages, and mentions.`}
        action={<TruSphereSignInButton onPress={openAccount} />}
      />
    );
  }
  return (
    <ScreenEmptyState
      title={gt`Ping isn't set up here`}
      detail={gt`Connect to a computer running The Hub that has Ping turned on. Its relay is set in Settings → Ping on that computer.`}
    />
  );
}

function ConversationList(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const leading = usePlacesButton();
  const now = usePresenceClock();
  const [query, setQuery] = useState("");
  const clearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();

  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
  );
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: null } }),
  );
  const cards = useTruSphereCards(environmentId, overview.data?.people);
  const { prefs, scope, layout, change, mute, synced } = usePingSidebar(
    environmentId,
    overview.data,
  );
  const messages = usePingMessages(environmentId, overview.data);
  const rowOrder = useRowOrder(synced);
  const [options, setOptions] = useState<{ id: string; name: string } | null | undefined>(
    undefined,
  );
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [emoji, setEmoji] = useState("");
  const activity = useAtomValue(pingActivity(scope));
  const recent = useSyncExternalStore(activity.subscribe, activity.read);
  const on = usePingFeatures(environmentId);
  const act = useAtomCommand(teamRelayEnvironment.chatAction, { reportFailure: false });
  const [notify, setNotify] = useState(false);
  const quietLabel = usePingQuietLabel(environmentId, now);
  const [find, setFind] = useState<FindView | null>(null);
  const canFind = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const [filter, setFilter] = useState("all");
  const [editor, edit] = useState<SectionEdit | null>(null);
  const open = (conversationKey: string, thread?: string) =>
    navigation.navigate("MessagingConversation", {
      environmentId,
      conversationKey,
      ...(thread ? { thread } : {}),
    });

  const openFile = useFileMessage(environmentId, open);
  if (overview.data === null) {
    return (
      <>
        <AppBar title={gt`Ping`} leading={leading} />
        {overview.error === null ? null : (
          <ScreenEmptyState title={gt`Ping is unavailable`} detail={overview.error} />
        )}
      </>
    );
  }
  const data = overview.data;
  const inbox = pingInbox(data, live.data, now, prefs, query, gt`You`, gt`Attachment`, cards);
  const visible = inbox.flatMap((group) => group.rows);
  const rows =
    synced && !query.trim() ? phoneInboxRows(data, visible, live.data?.pings, null) : visible;
  const input: Parameters<typeof mobilePingList>[0] = {
    rows,
    overview: data,
    layout,
    filter:
      (filter === "activity" && !on("activity")) || (filter === "files" && !on("files"))
        ? "all"
        : filter,
    query,
    activity,
    recent,
    m,
    setFilter,
    change: (next) => {
      const section = editor?.id ? next.custom.find((s) => s.id === editor.id) : next.custom.at(-1);
      change(
        synced && editor && !editor.remove && section
          ? saveSection(next, section.id, section.name, undefined, emoji.trim())
          : next,
      );
    },
    editor,
    edit: (next) => {
      setEmoji(layout.custom.find((s) => s.id === next?.id)?.emoji ?? "");
      edit(next);
    },
    directory: () => navigation.navigate("NewMessage", { environmentId }),
    mute,
  };
  const list = mobilePingList(input);
  const { submit, valid, label, confirm, title, links, rowMenu, grouped, filter: current } = list;
  const outbox = messages.drafts || messages.scheduled;
  const sections = phoneSections(
    list,
    input,
    synced
      ? {
          settings: synced.settings,
          now,
          activityKnown: data.activityKnown === true,
          revealed,
          drafts: new Set([
            ...recent.drafts.map((d) => d.key),
            ...Object.values(messages.writing ?? {}).flatMap((e) =>
              e.value ? [draftDestination(e.id).key] : [],
            ),
          ]),
        }
      : null,
  );
  const actions = list.actions
    .filter(
      (action) =>
        (!outbox || action.id !== "sent") &&
        !(action.id === "directory" && canFind && on("directory")),
    )
    .map((action) =>
      outbox && action.id === "drafts"
        ? { id: "drafts", title: gt`Drafts & sent`, select: () => setFilter("drafts") }
        : action.id === "saved" && messages.later
          ? { id: "saved", title: gt`Later`, select: () => setFilter("saved") }
          : action.id === "mentions" && on("activity")
            ? { id: "activity", title: gt`Activity`, select: () => setFilter("activity") }
            : action,
    );
  if (canFind && on("search"))
    actions.splice(
      1,
      0,
      { id: "search", title: gt`Search Ping`, select: () => setFind("search") },
      { id: "switcher", title: gt`Quick switcher`, select: () => setFind("switcher") },
    );
  if (canFind && on("directory"))
    actions.splice(3, 0, {
      id: "directory",
      title: gt`People directory`,
      select: () => setFind("directory"),
    });
  if (on("files"))
    actions.splice(4, 0, { id: "files", title: gt`Files`, select: () => setFilter("files") });
  if (on("notifications"))
    actions.push({
      id: "notifications",
      title: gt`Ping notifications`,
      select: () => setNotify(true),
    });
  if (on("shortcuts"))
    actions.push({
      id: "read",
      title: gt`Mark all as read`,
      select: async () => {
        const result = await act({ environmentId, input: { _tag: "markAllRead" } });
        if (result._tag === "Failure")
          Dialog.alert(
            gt`Couldn't mark everything read`,
            chatFailure(result, gt`Try again.`) ?? undefined,
          );
      },
    });
  const view =
    filter === "drafts" && outbox
      ? "drafts"
      : filter === "saved" && messages.later
        ? "later"
        : (filter === "activity" || filter === "threads" || filter === "files") && on(filter)
          ? filter
          : null;
  if (view)
    return (
      <>
        <AppBar
          leading={leading}
          title={
            view === "drafts"
              ? gt`Drafts & sent`
              : view === "later"
                ? gt`Later`
                : view === "activity"
                  ? gt`Activity`
                  : view === "threads"
                    ? gt`Threads`
                    : gt`Files`
          }
        />
        <View className="flex-1" style={{ paddingBottom: Math.max(insets.bottom, clearance) + 8 }}>
          <Button
            label={gt`Back to conversations`}
            size="compact"
            tone="text"
            onPress={() => setFilter("all")}
          />
          {view === "drafts" ? (
            <PingDrafts
              environmentId={environmentId}
              messages={messages}
              overview={data}
              open={open}
              source={openFile}
            />
          ) : view === "later" ? (
            <PingLater messages={messages} overview={data} open={open} source={openFile} />
          ) : view === "files" ? (
            <PingFiles
              environmentId={environmentId}
              overview={data}
              live={live.data}
              open={openFile}
            />
          ) : (
            <PingInbox
              key={scope + view}
              view={view}
              initialFilter="all"
              environmentId={environmentId}
              overview={data}
              open={open}
            />
          )}
        </View>
      </>
    );
  return (
    <>
      {notify ? (
        <PingNotificationSheet environmentId={environmentId} close={() => setNotify(false)} />
      ) : null}
      {find ? (
        <PingFindSheet
          environmentId={environmentId}
          overview={data}
          live={live.data}
          start={find}
          initialQuery={query}
          close={() => setFind(null)}
        />
      ) : null}
      <PingListKeys
        environmentId={environmentId}
        blocked={notify || !!find || !!editor || options !== undefined || !grouped}
        sections={sections}
        setFilter={(id) => {
          if (id === "switcher") setFind("switcher");
          else {
            setQuery("");
            setFilter(id);
          }
        }}
      />
      <AppBar
        leading={leading}
        title={gt`Ping`}
        search={{ value: query, onChangeText: setQuery, placeholder: gt`Search conversations` }}
        actions={[
          {
            icon: "square.and.pencil",
            accessibilityLabel: gt`New message`,
            onPress: () => navigation.navigate("NewMessage", { environmentId }),
          },
        ]}
      />
      {synced && options !== undefined ? (
        <PingSidebarOptions
          synced={synced}
          section={options}
          rows={rows}
          onClose={() => setOptions(undefined)}
        />
      ) : null}
      <ScreenScrollView
        key={editor ? "editor" : "list"}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, clearance) + 16 }}
      >
        {editor ? (
          <View className="gap-2 px-4 py-3">
            <Text className="text-sm text-foreground-muted">{label}</Text>
            {editor.remove ? (
              <Text>{editor.name}</Text>
            ) : (
              <AppTextInput
                autoFocus
                maxLength={48}
                accessibilityLabel={label}
                value={editor.name}
                onChangeText={(name) => edit({ ...editor, name })}
                className={cn(PLAIN_INPUT_CLASS_NAME, "min-h-10")}
              />
            )}
            {synced && !editor.remove ? (
              <AppTextInput
                accessibilityLabel={gt`Section emoji`}
                placeholder={gt`Emoji (optional)`}
                value={emoji}
                maxLength={16}
                onChangeText={setEmoji}
                className={cn(PLAIN_INPUT_CLASS_NAME, "min-h-10")}
              />
            ) : null}
            <View className="flex-row gap-3">
              <Button label={confirm} disabled={!valid} onPress={submit} />
              <Button tone="text" label={gt`Cancel`} onPress={() => edit(null)} />
            </View>
          </View>
        ) : (
          <>
            {quietLabel ? (
              <Button
                label={quietLabel}
                size="compact"
                tone="text"
                onPress={() => setNotify(true)}
              />
            ) : null}
            {query.trim() && on("search") && canFind ? (
              <Button label={gt`Search messages`} tone="text" onPress={() => setFind("search")} />
            ) : null}
            {!query.trim() ? (
              <Menu
                actions={actions.map(({ id, title }) => ({ id, title }))}
                onPressAction={({ nativeEvent }) =>
                  actions.find((action) => action.id === nativeEvent.event)?.select()
                }
              >
                <Pressable accessibilityRole="button" className="px-5 py-3">
                  <Text className="font-t3-medium text-base">{title + "  ⌄"}</Text>
                </Pressable>
              </Menu>
            ) : null}
            {synced && !query.trim() && current === "all" ? (
              <View className="px-4">
                <Button
                  tone="text"
                  size="compact"
                  label={
                    synced.settings.prefs.unreadOnly
                      ? gt`Unread only · Sidebar options`
                      : gt`Sidebar options`
                  }
                  onPress={() => setOptions(null)}
                />
              </View>
            ) : null}
            {(grouped && !sections.length) || (!grouped && current !== "saved" && !links.length) ? (
              <EmptyState
                variant="plain"
                title={gt`No conversations found`}
                detail={gt`Try another name or message.`}
              />
            ) : null}
            {sections.map((section) => (
              <View key={section.id} className="pb-2">
                <OrganizationMenu
                  options={
                    synced && current === "all" && !query.trim() && section.kind !== "archived"
                      ? [
                          ...section.options,
                          {
                            id: "options",
                            title: gt`Section options`,
                            select: () => setOptions(section),
                          },
                        ]
                      : section.options
                  }
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: section.open }}
                    onPress={section.toggle}
                    disabled={current !== "all" || !!query.trim()}
                    className="px-5 py-2"
                  >
                    <Text className="font-t3-medium text-sm text-foreground-muted">
                      {(section.open ? "⌄  " : "›  ") +
                        (section.emoji ? section.emoji + " " : "") +
                        section.name +
                        (section.unread ? " · " + section.unread : "")}
                    </Text>
                  </Pressable>
                </OrganizationMenu>
                {section.rows.map((row, index) => (
                  <ConversationRow
                    key={row.key}
                    row={row}
                    options={
                      synced && current === "all" && !query.trim()
                        ? [...rowMenu(row), ...rowOrder(section, row, index)]
                        : rowMenu(row)
                    }
                    onOpen={() => open(row.key)}
                  />
                ))}
                {section.open && section.inactive > 0 ? (
                  <Button
                    tone="text"
                    size="compact"
                    label={
                      section.revealed
                        ? gt`Hide inactive (${{ count: section.inactive }})`
                        : gt`${{ count: section.inactive }} inactive · Show all`
                    }
                    onPress={() =>
                      setRevealed((prev) => {
                        const next = new Set(prev);
                        if (!next.delete(section.id)) next.add(section.id);
                        return next;
                      })
                    }
                  />
                ) : null}
              </View>
            ))}
            {links.map((link) => (
              <Pressable
                key={link.sentId ?? link.key + (link.rootId ?? "")}
                onPress={() => open(link.key, link.rootId)}
                className="gap-1 px-5 py-3"
              >
                <Text className="font-t3-medium text-base">{link.title}</Text>
                <Text numberOfLines={2} className="text-sm text-foreground-muted">
                  {link.excerpt}
                </Text>
              </Pressable>
            ))}
            {current === "saved" && !prefs.savedMessages.length ? (
              <Text> {m(msg("No saved messages yet."))}</Text>
            ) : null}
            {current !== "saved" || prefs.savedMessages.length === 0 ? null : (
              <View className="pb-2">
                <Text className="px-5 pb-1 pt-3 text-xs uppercase text-foreground-muted">
                  {gt({ context: "Messaging list section, messages this person saved" })`Saved`}
                </Text>
                {prefs.savedMessages.map((saved) => (
                  <View
                    key={saved.messageId}
                    className="flex-row items-center gap-3 border-b border-border-subtle px-5 py-3"
                  >
                    <Pressable
                      accessibilityRole="button"
                      className="min-w-0 flex-1 active:opacity-70"
                      onPress={() => open(saved.conversationKey)}
                    >
                      <Text className="font-t3-medium text-sm text-foreground">{saved.author}</Text>
                      <Text numberOfLines={2} className="text-sm text-foreground-muted">
                        {saved.excerpt || gt`Open the conversation`}
                      </Text>
                    </Pressable>
                    <Button
                      label={gt`Remove`}
                      tone="text"
                      size="compact"
                      onPress={() => void flipSavedMessage(saved)}
                    />
                  </View>
                ))}
              </View>
            )}
          </>
        )}
      </ScreenScrollView>
    </>
  );
}

function PingListKeys({
  environmentId,
  blocked,
  sections,
  setFilter,
}: {
  environmentId: EnvironmentId;
  blocked: boolean;
  sections: ReturnType<typeof phoneSections>;
  setFilter: (value: string) => void;
}) {
  usePingKeys(environmentId, blocked, null, () => sections, setFilter);
  return null;
}

function OrganizationMenu({
  options,
  children,
}: {
  readonly options: readonly PingMenuChoice[];
  readonly children: ReactElement;
}) {
  if (!options.length) return children;
  return (
    <Menu
      shouldOpenOnLongPress
      actions={options.map(({ id, title }) => ({ id, title }))}
      onPressAction={({ nativeEvent }) =>
        options.find((option) => option.id === nativeEvent.event)?.select()
      }
    >
      {children}
    </Menu>
  );
}

function ConversationRow({
  row,
  options,
  onOpen,
}: {
  readonly row: PingRow;
  readonly options: readonly PingMenuChoice[];
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  return (
    <OrganizationMenu options={options}>
      <Pressable
        accessibilityRole="button"
        className={cn(
          "flex-row items-center gap-3 px-4 active:bg-row-hover",
          (row.muted || row.archived) && "opacity-60",
        )}
        onPress={onOpen}
      >
        <PingAvatar avatar={row.avatar} channel={row.section === "channels"} size="list" />
        <View className="min-w-0 flex-1 flex-row items-center gap-2 border-b border-border-subtle py-3">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              className={cn(
                "text-base text-foreground",
                row.badge ? "font-t3-bold" : "font-t3-medium",
              )}
            >
              {row.title}
              {row.muted ? " · " + gt`Muted` : ""}
              {row.joined ? "" : " · " + gt`Not joined`}
            </Text>
            {row.preview ? (
              <Text
                numberOfLines={1}
                className={cn(
                  "text-sm",
                  row.badge ? "text-foreground" : "text-foreground-secondary",
                )}
              >
                {row.preview}
              </Text>
            ) : null}
          </View>
          <View className="items-end gap-1">
            {row.lastActivityAt > 0 ? (
              <Text
                className={cn("text-xs", row.badge ? "text-primary-text" : "text-foreground-muted")}
              >
                <RelativeTime timestamp={new Date(row.lastActivityAt * 1000).toISOString()} />
              </Text>
            ) : null}
            {row.badge ? (
              <View
                className={cn(
                  "min-w-5 items-center rounded-full px-1.5 py-0.5",
                  row.mentionCount ? "bg-danger-foreground" : "bg-primary",
                )}
              >
                <Text
                  className={cn(
                    "font-t3-bold text-xs",
                    row.mentionCount ? "text-danger" : "text-primary-foreground",
                  )}
                >
                  {row.badge}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>
    </OrganizationMenu>
  );
}

export function NewMessageScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const now = usePresenceClock();
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const overview = useEnvironmentQuery(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
  );
  const live = useEnvironmentQuery(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: null } }),
  );
  const act = useAtomCommand(teamRelayEnvironment.chatAction, {
    label: "Messaging",
    reportFailure: false,
  });
  const cards = useTruSphereCards(environmentId, overview.data?.people);
  const groups = overview.data ? pingRecipients(overview.data, live.data, now, query, cards) : [];
  const titles = {
    frequent: gt`Frequent`,
    people: gt`People`,
    channels: gt`Channels`,
    bots: gt`Bots`,
  };
  const labels = { own: gt`your bot`, team: gt`team bot`, bot: gt`bot` };
  const choose = async (row: PingRecipient) => {
    if (busy) return;
    let conversationKey = row.key;
    if (row.kind === "person") {
      setFailure(null);
      setBusy(true);
      const result = await act({ environmentId, input: { _tag: "startDm", people: [row.key] } });
      setBusy(false);
      if (result._tag !== "Success" || result.value.groupId === undefined) {
        setFailure(chatFailure(result, gt`Couldn't start the conversation.`));
        return;
      }
      conversationKey = "g:" + result.value.groupId;
    }
    if (navigation.isFocused())
      navigation.dispatch(
        StackActions.replace("MessagingConversation", {
          environmentId,
          conversationKey,
          focusComposer: true,
        }),
      );
  };
  const error = failure ?? overview.error;
  return (
    <>
      <AppBar title={gt`New message`} onBack={() => navigation.goBack()} />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      >
        <View className="flex-row items-center gap-3 border-b border-border-subtle px-4 py-3">
          <Text className="font-t3-medium text-base text-foreground-secondary">{gt`To`}</Text>
          <AppTextInput
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel={gt`To`}
            placeholder={gt`Type a name, channel, or bot`}
            value={query}
            onChangeText={setQuery}
            className={cn(PLAIN_INPUT_CLASS_NAME, "min-h-10 flex-1")}
          />
        </View>
        {error ? <Notice tone="danger" message={error} /> : null}
        {groups.map((group) => (
          <View key={group.id}>
            <Text className="px-4 pb-1 pt-4 text-xs uppercase text-foreground-muted">
              {titles[group.id]}
            </Text>
            {group.rows.map((row) => (
              <Pressable
                key={row.key}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => void choose(row)}
                className="flex-row items-center gap-3 px-4 py-2 active:bg-row-hover"
              >
                <PingAvatar avatar={row.avatar} channel={row.kind === "channel"} size="list" />
                <Text className="flex-1 font-t3-medium text-base">
                  {row.title}
                  {row.botLabel ? (
                    <Text className="text-sm text-foreground-secondary">
                      {" · " + labels[row.botLabel]}
                    </Text>
                  ) : null}
                </Text>
                {row.avatar.online ? (
                  <Text className="text-xs text-foreground-muted">{gt`Online`}</Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        ))}
        {overview.data && groups.length === 0 ? (
          <Text className="p-5 text-center text-foreground-muted">{gt`No matches`}</Text>
        ) : null}
      </ScreenScrollView>
    </>
  );
}
