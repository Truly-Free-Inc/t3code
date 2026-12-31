import { useAtomValue } from "@effect/atom-react";
import { nextPingRow, pingActivity, pingScope } from "@t3tools/client-runtime/state/ping-sidebar";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  teamRelayFailure,
  type TeamRelayLiveState,
} from "@t3tools/client-runtime/state/team-relay";
import {
  pingInbox,
  pingRecipients,
  type PingRecipient,
  type PingRow,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural } from "gt-i18n";
import { useState, useSyncExternalStore } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import {
  useHardwareKeyboardCommand,
  type HardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";
import { FieldRow } from "../settings/controls.tsx";
import {
  flipConversationMute,
  flipSavedMessage,
  useMessagingPrefs,
} from "./messagingPrefsStore.ts";
import {
  teamRelayEnvironment,
  useMessagingEnvironmentId,
  useTruSphereCards,
} from "./messagingState.ts";
import { PingActivityView } from "./PingActivityView.tsx";
import { PingAvatar } from "./PingAvatar.tsx";
import { PingEmojiAdminPanel } from "./PingCustomEmoji.tsx";
import { PingDirectoryView } from "./PingDirectoryView.tsx";
import { PingDraftsView } from "./PingDraftsView.tsx";
import { PingFilesBrowserView } from "./PingFilesBrowserView.tsx";
import { PingHuddleRowBadge } from "./PingHuddleBanner.tsx";
import { PingLaterView } from "./PingLaterView.tsx";
import {
  useNitroDraftConversations,
  useNitroPingLaterSync,
  useNitroReminderDelivery,
} from "./pingLaterSync.ts";
import { buildNitroPingList, type NitroSectionEdit } from "./pingNitroInbox.ts";
import {
  PingNotifySettingsView,
  PingPauseBellButton,
  useNitroPingNotifications,
} from "./PingNotifySettingsView.tsx";
import { PingSearchView } from "./PingSearchView.tsx";
import { PingSwitcherView, rememberRecentPing } from "./PingSwitcherView.tsx";
import {
  markAllPingRead,
  showBriefToast,
  toggleRevealedSection,
  useDrawnPingSections,
  useIsPingOrgAdmin,
  useNitroPingSidebar,
  useNitroPingSidebarImport,
  usePingFeature,
  usePingServerConfig,
  usePingViewRequests,
  useRevealedSections,
} from "./pingSidebarStorage.ts";
import { applyNitroMuteChoice, nitroSyncedInboxRows } from "./pingSidebarStorage.logic.ts";
import { PingThreadsView } from "./PingThreadsView.tsx";

/** apps/mobile's Messaging tab: every channel and DM on this server's relay. */
export function MessagingScreen() {
  const m = useMessages();
  const environmentId = useMessagingEnvironmentId();
  const [query, setQuery] = useState("");
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return (
    <>
      <NavigationBar
        search={{ placeholder: m(msg("Search conversations")), onChange: setQuery }}
        actions={{
          items:
            environmentId === null
              ? []
              : [
                  {
                    id: "new",
                    title: m(msg("New message")),
                    systemImage: "square.and.pencil",
                  },
                ],
          onSelect: () => {
            if (environmentId !== null) navigation.navigate("NewMessage", { environmentId });
          },
        }}
        title={{ text: m(msg({ context: "navigation tab" })`Ping`) }}
      />
      {environmentId === null ? (
        <ScrollPage paddingTop={24} paddingHorizontal={16}>
          <ListMessage
            icon="bubble.left.and.bubble.right"
            key="unset"
            title={m(msg("Ping isn't set up here"))}
            detail={m(
              msg(
                "Connect to a computer running The Hub that has Ping turned on. Its relay is set in Settings → Ping on that computer.",
              ),
            )}
          />
        </ScrollPage>
      ) : (
        <ConversationList key={environmentId} environmentId={environmentId} query={query} />
      )}
    </>
  );
}

function ConversationList(props: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
}) {
  const { environmentId, query } = props;
  const m = useMessages();
  const overviewResult = useAtomValue(
    teamRelayEnvironment.chatOverview({ environmentId, input: {} }),
  );
  const liveResult = useAtomValue(
    teamRelayEnvironment.chatLive({ environmentId, input: { conversation: null } }),
  );
  const overview = AsyncResult.getOrElse(overviewResult, () => null);
  const live = AsyncResult.getOrElse(liveResult, () => null);

  if (overview === null) {
    return overviewResult._tag === "Failure" ? (
      <ScrollPage paddingTop={24} paddingHorizontal={16}>
        <ListMessage
          icon="bubble.left.and.bubble.right"
          key="error"
          title={m(msg("Ping is unavailable"))}
          detail={formatQueryError(overviewResult.cause, m)}
        />
      </ScrollPage>
    ) : null;
  }

  const scope = pingScope(environmentId, overview.me);
  return (
    <ConversationInbox
      key={scope}
      environmentId={environmentId}
      scope={scope}
      overview={overview}
      live={live}
      query={query}
    />
  );
}

function ConversationInbox(props: {
  readonly environmentId: EnvironmentId;
  readonly scope: string;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly query: string;
}) {
  const { environmentId, scope, overview, live, query } = props;
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const prefs = useMessagingPrefs();
  const now = useSecondClock(true, (ms) => Math.floor(ms / 30000) * 30000);
  const cards = useTruSphereCards(environmentId, overview.people);
  const activity = useAtomValue(pingActivity(scope));
  const recent = useSyncExternalStore(activity.subscribe, activity.read);

  const config = usePingServerConfig(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const linkPreviewsManaged = isManagedSettingPath(config?.managedPolicy, "messagingLinkPreviews");
  const linkPreviewsEnabled = config?.settings.messagingLinkPreviews !== false;

  const flags = {
    sidebar: usePingFeature(environmentId, "sidebar"),
    activity: usePingFeature(environmentId, "activity"),
    threads: usePingFeature(environmentId, "threads"),
    later: usePingFeature(environmentId, "later"),
    drafts: usePingFeature(environmentId, "drafts"),
    scheduledSend: usePingFeature(environmentId, "scheduledSend"),
    files: usePingFeature(environmentId, "files"),
    linkPreviews: usePingFeature(environmentId, "linkPreviews"),
    shortcuts: usePingFeature(environmentId, "shortcuts"),
    emoji: usePingFeature(environmentId, "emoji"),
    huddles: usePingFeature(environmentId, "huddles"),
    search: usePingFeature(environmentId, "search"),
    directory: usePingFeature(environmentId, "directory"),
    notifications: usePingFeature(environmentId, "notifications"),
  };
  const isOrgAdmin = useIsPingOrgAdmin(environmentId);
  const {
    layout,
    change,
    synced,
    muteSyncOn,
    muteSynced,
    sidebarEntries,
    syncMute,
    effectiveNotifyOverrides,
  } = useNitroPingSidebar(environmentId, scope, prefs);
  const pingNotifications = useNitroPingNotifications(environmentId);
  const revealed = useRevealedSections(scope);

  const [filter, setFilter] = useState("all");
  const [draftsTabRequest, setDraftsTabRequest] = useState<{
    readonly tab: "drafts" | "scheduled" | "sent";
    readonly seq: number;
  }>({ tab: "drafts", seq: 0 });
  const [editor, edit] = useState<NitroSectionEdit | null>(null);
  const [emojiAdminOpen, setEmojiAdminOpen] = useState(false);
  const [searchOverlay, setSearchOverlay] = useState<{ readonly initialQuery?: string } | null>(
    null,
  );
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [notifySettingsOpen, setNotifySettingsOpen] = useState(false);

  // Close overlays immediately when their feature switch turns off so re-enabling won't reopen them (C11).
  if (!flags.emoji && emojiAdminOpen) setEmojiAdminOpen(false);
  if (!flags.search && searchOverlay !== null) setSearchOverlay(null);
  if (!flags.search && switcherOpen) setSwitcherOpen(false);
  if (!flags.notifications && notifySettingsOpen) setNotifySettingsOpen(false);
  if (!flags.directory && filter === "people-directory") setFilter("all");

  usePingViewRequests((requested) => {
    setEmojiAdminOpen(false);
    setSearchOverlay(null);
    setSwitcherOpen(false);
    setNotifySettingsOpen(false);
    edit(null);
    if (requested === "scheduled") {
      setDraftsTabRequest((prev) => ({ tab: "scheduled", seq: prev.seq + 1 }));
      setFilter("drafts");
      return;
    }
    setFilter(requested);
  });

  const open = (conversationKey: string, thread?: string, messageId?: string) => {
    if (flags.search) rememberRecentPing(scope, conversationKey);
    navigation.navigate("MessagingConversation", {
      environmentId,
      conversationKey,
      ...(thread ? { thread } : {}),
      ...(messageId ? { messageId } : {}),
    });
  };

  // Apply synced mutes to `pingInbox` so unread counts follow synced mutes even when only
  // `notifications` is on (with `sidebar` off), keeping muted mentions in Unreads (C4).
  const inboxPrefs = muteSynced ? { ...prefs, notifyOverrides: effectiveNotifyOverrides } : prefs;
  const rawRows = pingInbox(
    overview,
    live,
    now,
    inboxPrefs,
    query,
    m(msg("You")),
    m(msg("Attachment")),
    cards,
  ).flatMap((group) => group.rows);
  const allRows = flags.sidebar
    ? nitroSyncedInboxRows(
        overview,
        rawRows,
        prefs.notifyOverrides,
        live?.pings,
        synced?.settings.muted,
        null,
        flags.notifications,
      )
    : flags.notifications
      ? rawRows.map((row) => ({ ...row, mutedMentions: true }))
      : rawRows;

  useNitroPingSidebarImport({
    environmentId,
    scope,
    sidebarOn: flags.sidebar,
    notificationsOn: flags.notifications,
    entries: sidebarEntries,
    prefs,
    overview,
  });
  useNitroPingLaterSync({ environmentId, scope, overview, activity, prefs });
  const doNotDisturb = config?.settings.messagingDoNotDisturb === true;
  useNitroReminderDelivery(environmentId, overview.me, doNotDisturb);
  const draftConversations = useNitroDraftConversations(environmentId, activity);

  const list = buildNitroPingList({
    rows: allRows,
    overview,
    layout,
    synced,
    flags,
    isOrgAdmin,
    filter,
    query,
    now,
    revealed,
    activity,
    recent,
    m,
    setFilter,
    change,
    editor,
    edit,
    directory: () => navigation.navigate("NewMessage", { environmentId }),
    mute: (row) => {
      applyNitroMuteChoice({
        sidebarOn: muteSyncOn,
        synced: muteSynced,
        key: row.key,
        nextMuted: !row.muted,
        syncMute,
        flipLocal: () =>
          flipConversationMute({ key: row.key, kind: row.kind, global: "dms-and-mentions" }),
        onLoading: () =>
          showBriefToast(m(msg("Ping is still loading your sidebar. Try again in a moment."))),
      });
    },
    markAllRead: () => {
      void markAllPingRead(environmentId, m(msg("Couldn't mark everything read")));
    },
    openEmojiAdmin: () => setEmojiAdminOpen(true),
    openSearch: () => setSearchOverlay({}),
    openSwitcher: () => setSwitcherOpen(true),
    openNotifySettings: pingNotifications ? () => setNotifySettingsOpen(true) : undefined,
    draftConversations,
    linkPreviewsSetting: {
      enabled: linkPreviewsEnabled,
      disabled: !canWriteSettings || linkPreviewsManaged,
      toggle: () => {
        void runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          {
            environmentId,
            input: { patch: { messagingLinkPreviews: !linkPreviewsEnabled } },
          },
          { reportFailure: false },
        ).then((result) => {
          if (result._tag === "Failure") {
            showBriefToast(
              teamRelayFailure(Cause.squash(result.cause)) ??
                m(msg("Could not update link preview setting.")),
            );
          }
        });
      },
    },
  });

  useDrawnPingSections(scope, list.sections);

  const enabledShortcuts: HardwareKeyboardCommand[] = [];
  if (!editor && !emojiAdminOpen && !searchOverlay && !switcherOpen && !notifySettingsOpen) {
    if (flags.sidebar || flags.shortcuts) {
      enabledShortcuts.push("pingPrevious", "pingNext");
    }
    if (flags.shortcuts) {
      enabledShortcuts.push("pingPreviousUnread", "pingNextUnread", "pingMarkAllRead");
    }
    if (flags.search) enabledShortcuts.push("pingSwitcher");
    if (flags.activity || flags.threads || flags.files) {
      enabledShortcuts.push("pingViewAll");
    }
    if (flags.activity) enabledShortcuts.push("pingViewActivity");
    if (flags.threads) enabledShortcuts.push("pingViewThreads");
    if (flags.files) enabledShortcuts.push("pingViewFiles");
  }

  useHardwareKeyboardCommand(enabledShortcuts, (command) => {
    if (command === "pingSwitcher") {
      setSwitcherOpen(true);
      return true;
    }
    if (command === "pingViewAll") {
      setFilter("all");
      return true;
    }
    if (command === "pingViewActivity") {
      setFilter("activity");
      return true;
    }
    if (command === "pingViewThreads") {
      setFilter("threads");
      return true;
    }
    if (command === "pingViewFiles") {
      setFilter("files");
      return true;
    }
    if (command === "pingMarkAllRead") {
      void markAllPingRead(environmentId, m(msg("Couldn't mark everything read")));
      return true;
    }
    const step = command === "pingPrevious" || command === "pingPreviousUnread" ? -1 : 1;
    const unreadOnly = command === "pingPreviousUnread" || command === "pingNextUnread";
    const target = nextPingRow(list.sections, null, step, unreadOnly);
    if (target) open(target.key);
    return true;
  });

  if (emojiAdminOpen && flags.emoji && isOrgAdmin) {
    return (
      <PingEmojiAdminPanel environmentId={environmentId} onClose={() => setEmojiAdminOpen(false)} />
    );
  }

  if (searchOverlay !== null && flags.search) {
    return (
      <PingSearchView
        environmentId={environmentId}
        overview={overview}
        live={live}
        filesOn={flags.files}
        initialQuery={searchOverlay.initialQuery}
        onOpenMessage={(conversationKey, messageId, thread) => {
          setSearchOverlay(null);
          open(conversationKey, thread, messageId);
        }}
        onClose={() => setSearchOverlay(null)}
      />
    );
  }

  if (switcherOpen && flags.search) {
    return (
      <PingSwitcherView
        environmentId={environmentId}
        scope={scope}
        overview={overview}
        onOpenConversation={(conversationKey) => {
          setSwitcherOpen(false);
          open(conversationKey);
        }}
        onSearchMessages={(initialQuery) => {
          setSwitcherOpen(false);
          setSearchOverlay({ initialQuery });
        }}
        onClose={() => setSwitcherOpen(false)}
      />
    );
  }

  if (notifySettingsOpen && flags.notifications && pingNotifications) {
    return (
      <PingNotifySettingsView
        notifications={pingNotifications}
        onClose={() => setNotifySettingsOpen(false)}
      />
    );
  }

  const {
    actions,
    submit,
    valid,
    label,
    confirm,
    title,
    links,
    sections,
    rowMenu,
    grouped,
    filter: current,
    sidebarOptions,
    unreadOnlyActive,
    clearUnreadOnly,
    activeCustomView,
  } = list;

  return (
    <ScrollPage
      key={editor ? "editor" : (activeCustomView ?? "list")}
      gap={20}
      paddingTop={12}
      paddingBottom={16}
      paddingHorizontal={16}
    >
      {editor ? (
        <GroupedSection title={label}>
          {editor.remove ? (
            <GroupedRow title={editor.name} />
          ) : (
            <>
              <FieldRow
                key={editor.id ?? "new"}
                placeholder={label}
                defaultValue={editor.name}
                autoFocus
                maxLength={48}
                onChange={(name) => edit({ ...editor, name })}
              />
              {flags.sidebar ? (
                <FieldRow
                  key={`${editor.id ?? "new"}-emoji`}
                  placeholder={m(msg("Emoji (optional)"))}
                  defaultValue={editor.emoji ?? ""}
                  maxLength={16}
                  onChange={(emoji) => edit({ ...editor, emoji })}
                />
              ) : null}
            </>
          )}
          <GroupedRow title={confirm} disabled={!valid} onPress={submit} />
          <GroupedRow title={m(msg("Cancel"))} onPress={() => edit(null)} />
        </GroupedSection>
      ) : (
        <>
          {!query.trim() ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View layout={{ flex: 1 }}>
                <GroupedRow title={title} icon="line.3.horizontal.decrease.circle" />
                <MenuOverlay
                  accessibilityTitle={title}
                  items={actions.map(({ id, title: itemTitle }) => ({
                    id,
                    title: itemTitle,
                    group: "",
                    on: id === current,
                  }))}
                  onSelect={(id) => actions.find((action) => action.id === id)?.select()}
                />
              </View>
              {flags.notifications && pingNotifications ? (
                <PingPauseBellButton
                  notifications={pingNotifications}
                  now={now}
                  onOpenSettings={() => setNotifySettingsOpen(true)}
                />
              ) : null}
              {sidebarOptions.length > 0 ? (
                <View
                  layout={{ paddingHorizontal: 12, paddingVertical: 10 }}
                  style={{ background: theme.groupedCard, cornerRadius: 12 }}
                >
                  <Text fontSize={14} fontWeight="medium" color={theme.primary}>
                    {m(msg("Options"))}
                  </Text>
                  <MenuOverlay
                    accessibilityTitle={m(msg("Sidebar options"))}
                    items={sidebarOptions.map(({ id, title: itemTitle, group, on }) => ({
                      id,
                      title: itemTitle,
                      group,
                      on: on === true,
                    }))}
                    onSelect={(id) => sidebarOptions.find((option) => option.id === id)?.select()}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {!query.trim() && unreadOnlyActive && grouped ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button compact label={`${m(msg("Unread only"))} ✕`} onPress={clearUnreadOnly} />
            </View>
          ) : null}

          {activeCustomView === "activity" ? (
            <PingActivityView
              environmentId={environmentId}
              overview={overview}
              cards={cards}
              onOpen={open}
            />
          ) : activeCustomView === "threads" ? (
            <PingThreadsView
              environmentId={environmentId}
              overview={overview}
              activity={activity}
              cards={cards}
              onOpen={(conversationKey, thread) => open(conversationKey, thread)}
            />
          ) : activeCustomView === "later" ? (
            <PingLaterView
              environmentId={environmentId}
              overview={overview}
              onOpen={(conversationKey, messageId) => open(conversationKey, undefined, messageId)}
            />
          ) : activeCustomView === "drafts" ? (
            <PingDraftsView
              key={`drafts:${draftsTabRequest.seq}`}
              environmentId={environmentId}
              overview={overview}
              activity={activity}
              initialTab={draftsTabRequest.seq > 0 ? draftsTabRequest.tab : undefined}
              onOpen={open}
            />
          ) : activeCustomView === "files" ? (
            <PingFilesBrowserView
              environmentId={environmentId}
              overview={overview}
              live={live}
              navigation={navigation}
              onOpenConversation={(conversationKey) => open(conversationKey)}
            />
          ) : activeCustomView === "people-directory" ? (
            <PingDirectoryView
              environmentId={environmentId}
              overview={overview}
              live={live}
              onOpenConversation={(conversationKey) => open(conversationKey)}
            />
          ) : (
            <>
              {(grouped && !sections.length) ||
              (!grouped && current !== "saved" && !links.length) ? (
                <Text color={theme.muted} fontSize={15}>
                  {m(msg("No conversations found"))}
                </Text>
              ) : null}
              {sections.map((section) => (
                <GroupedSection key={section.id}>
                  <ContextMenu
                    items={section.options.map(({ id, title: optTitle }) => ({
                      id,
                      title: optTitle,
                    }))}
                    onSelect={(id) => section.options.find((option) => option.id === id)?.select()}
                  >
                    <GroupedRow
                      title={section.name}
                      icon={section.open ? "chevron.down" : "chevron.right"}
                      detail={section.unread ? String(section.unread) : ""}
                      onPress={section.toggle}
                      disabled={current !== "all" || !!query.trim()}
                    />
                  </ContextMenu>
                  {section.rows.map((row) => {
                    const menu = rowMenu(row, section);
                    return (
                      <ContextMenu
                        key={row.key}
                        items={menu.map(({ id, title: optTitle }) => ({ id, title: optTitle }))}
                        onSelect={(id) => menu.find((option) => option.id === id)?.select()}
                      >
                        <ConversationRow
                          environmentId={environmentId}
                          row={row}
                          hasDraft={draftConversations.has(row.key)}
                          onOpen={() => open(row.key)}
                        />
                      </ContextMenu>
                    );
                  })}
                  {section.open && section.inactive > 0 ? (
                    <GroupedRow
                      title={
                        section.revealed
                          ? m(msg("Hide inactive"))
                          : m(
                              msg`${plural(
                                { count: section.inactive },
                                {
                                  one: part`Show ${{ count: section.inactive }} inactive`,
                                  other: part`Show all (${{ count: section.inactive }} inactive)`,
                                },
                              )}`,
                            )
                      }
                      onPress={() => toggleRevealedSection(scope, section.id)}
                    />
                  ) : null}
                </GroupedSection>
              ))}
              {links.length ? (
                <GroupedSection>
                  {links.map((link) => (
                    <GroupedRow
                      key={link.sentId ?? link.key + (link.rootId ?? "")}
                      title={link.title}
                      subtitle={link.excerpt}
                      onPress={() => open(link.key, link.rootId)}
                    />
                  ))}
                </GroupedSection>
              ) : null}
              {current === "saved" && !prefs.savedMessages.length ? (
                <Text> {m(msg("No saved messages yet."))}</Text>
              ) : null}
              {current !== "saved" || prefs.savedMessages.length === 0 ? null : (
                <GroupedSection
                  title={m(
                    msg({ context: "Messaging list section, messages this person saved" })`Saved`,
                  )}
                >
                  {prefs.savedMessages.map((saved) => (
                    <ContextMenu
                      key={saved.messageId}
                      items={[{ id: "remove", title: m(msg("Remove from saved")) }]}
                      onSelect={() => void flipSavedMessage(saved)}
                    >
                      <GroupedRow
                        title={saved.author}
                        subtitle={saved.excerpt || m(msg("Open the conversation"))}
                        onPress={() => open(saved.conversationKey)}
                      />
                    </ContextMenu>
                  ))}
                </GroupedSection>
              )}
            </>
          )}
        </>
      )}
    </ScrollPage>
  );
}

function ConversationRow({
  environmentId,
  row,
  hasDraft,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: PingRow;
  readonly hasDraft: boolean;
  readonly onOpen: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Pressable
      onPress={onOpen}
      layout={{ flexDirection: "row", alignItems: "center", padding: 12, gap: 10 }}
      style={{ opacity: row.muted || row.archived ? 0.6 : 1 }}
    >
      <PingAvatar avatar={row.avatar} channel={row.section === "channels"} size={40} />
      <View layout={{ flex: 1, gap: 3 }}>
        <Text
          fontSize={16}
          fontWeight={row.badge ? "bold" : "medium"}
          numberOfLines={0}
          color={theme.foreground}
        >
          {row.title + (row.joined ? "" : " · " + m(msg("Not joined")))}
        </Text>
        {hasDraft ? (
          <Text numberOfLines={1} fontSize={13} color={theme.primary}>
            {`✎ ${m(msg("Draft"))}`}
          </Text>
        ) : row.preview ? (
          <Text numberOfLines={1} fontSize={14} color={theme.muted}>
            {row.preview}
          </Text>
        ) : null}
      </View>
      <View layout={{ alignItems: "flex-end", gap: 4 }}>
        {row.conversation._tag === "group" ? (
          <PingHuddleRowBadge environmentId={environmentId} groupId={row.conversation.groupId} />
        ) : null}
        {row.lastActivityAt ? (
          <RelativeTimeText
            timestamp={new Date(row.lastActivityAt * 1000).toISOString()}
            fontSize={12}
            color={theme.muted}
          />
        ) : null}
        {row.badge ? (
          <View
            layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
            style={{
              background: row.mentionCount ? theme.danger : theme.primary,
              cornerRadius: 12,
            }}
          >
            <Text
              fontSize={12}
              color={row.mentionCount ? theme.dangerBackground : theme.primaryForeground}
            >
              {row.badge}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export function NewMessageScreen() {
  const { environmentId } = useRoute().params as DetailRoutes["NewMessage"];
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useSecondClock(true, (ms) => Math.floor(ms / 30000) * 30000);
  const result = useAtomValue(teamRelayEnvironment.chatOverview({ environmentId, input: {} }));
  const overview = AsyncResult.getOrElse(result, () => null);
  const live = AsyncResult.getOrElse(
    useAtomValue(teamRelayEnvironment.chatLive({ environmentId, input: { conversation: null } })),
    () => null,
  );
  const cards = useTruSphereCards(environmentId, overview?.people);
  const groups = overview ? pingRecipients(overview, live, now, query, cards) : [];
  const titles = {
    frequent: m(msg("Frequent")),
    people: m(msg("People")),
    channels: m(msg("Channels")),
    bots: m(msg("Bots")),
  };
  const labels = { own: m(msg("your bot")), team: m(msg("team bot")), bot: m(msg("bot")) };
  const choose = async (row: PingRecipient) => {
    if (busy) return;
    let conversationKey = row.key;
    if (row.kind === "person") {
      setBusy(true);
      setFailure(null);
      const started = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.chatAction,
        { environmentId, input: { _tag: "startDm", people: [row.key] } },
        { reportFailure: false },
      );
      setBusy(false);
      if (started._tag !== "Success" || started.value.groupId === undefined) {
        setFailure(
          (started._tag === "Failure" ? teamRelayFailure(Cause.squash(started.cause)) : null) ??
            m(msg("Couldn't start the conversation.")),
        );
        return;
      }
      conversationKey = "g:" + started.value.groupId;
    }
    if (navigation.isFocused())
      navigation.replace("MessagingConversation", {
        environmentId,
        conversationKey,
        focusComposer: true,
      });
  };
  const error = failure ?? (result._tag === "Failure" ? formatQueryError(result.cause, m) : null);
  return (
    <ScrollPage gap={12} paddingTop={12} paddingHorizontal={16} paddingBottom={16}>
      <FieldRow
        key="to"
        label={m(msg("To"))}
        autoFocus
        verbatim
        defaultValue=""
        placeholder={m(msg("Type a name, channel, or bot"))}
        onChange={setQuery}
      />
      {error ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      ) : null}
      {groups.map((group) => (
        <GroupedSection key={group.id} title={titles[group.id]}>
          {group.rows.map((row) => (
            <Pressable
              key={row.key}
              disabled={busy}
              onPress={() => void choose(row)}
              layout={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}
            >
              <PingAvatar avatar={row.avatar} channel={row.kind === "channel"} size={40} />
              <Text layout={{ flex: 1 }} fontSize={16} color={theme.foreground} numberOfLines={0}>
                {row.title + (row.botLabel ? " · " + labels[row.botLabel] : "")}
              </Text>
              {row.avatar.online ? (
                <Text fontSize={12} color={theme.muted}>
                  {m(msg("Online"))}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </GroupedSection>
      ))}
      {overview && groups.length === 0 ? (
        <Text fontSize={14} color={theme.muted}>
          {m(msg("No matches"))}
        </Text>
      ) : null}
    </ScrollPage>
  );
}
