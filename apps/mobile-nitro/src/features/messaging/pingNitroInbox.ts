import {
  groupPingRows,
  isPingRowUnread,
  mobilePingList,
  moveConversation,
  removeSection,
  reorderSection,
  saveSection,
  toggleSection,
  validSectionName,
  type PingActivity,
  type PingDestination,
  type PingLayout,
  type PingMenuChoice,
  type SectionEdit,
} from "@t3tools/client-runtime/state/ping-sidebar";
import {
  placeConversation,
  prefsChange,
  sectionSettingsChange,
  sortChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import {
  newClientOperationId,
  type PingRow,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import { sharedThreadRows } from "@t3tools/client-runtime/state/team-relay-shared-threads";
import type { PingSidebarSort } from "@t3tools/contracts/pingState";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { msg, type M } from "gt-i18n";

import type { SyncedNitroPingSidebar } from "./pingSidebarStorage.ts";

export interface NitroSectionEdit extends SectionEdit {
  readonly emoji?: string;
}

export interface NitroPingFlags {
  readonly sidebar: boolean;
  readonly activity: boolean;
  readonly threads: boolean;
  readonly later: boolean;
  readonly drafts: boolean;
  readonly scheduledSend: boolean;
  readonly files: boolean;
  readonly linkPreviews: boolean;
  readonly shortcuts: boolean;
  readonly emoji: boolean;
  readonly huddles: boolean;
  readonly search: boolean;
  readonly directory: boolean;
  readonly notifications: boolean;
}

const INACTIVE_DAYS_PRESETS = [7, 14, 30, 60, 90] as const;

export interface NitroSidebarOptionItem {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly on?: boolean;
  readonly select: () => void;
}

export interface NitroPingSectionView {
  readonly id: string;
  readonly kind: ReturnType<typeof groupPingRows>[number]["kind"];
  readonly name: string;
  readonly emoji?: string;
  readonly open: boolean;
  readonly count: number;
  readonly unread: number;
  readonly inactive: number;
  readonly revealed: boolean;
  readonly rows: readonly PingRow[];
  readonly options: ReadonlyArray<PingMenuChoice>;
  readonly toggle: () => void;
}

function inactiveChoices(current: number | "never" | "default" | undefined, m: M) {
  const days = new Set<number>(INACTIVE_DAYS_PRESETS);
  if (typeof current === "number") days.add(current);
  return [
    { value: "never" as const, label: m(msg("Never")) },
    ...[...days]
      .sort((a, b) => a - b)
      .map((count) => ({
        value: count,
        label: m(msg`After ${{ count }} days`),
      })),
  ];
}

function sortChoices(
  m: M,
): ReadonlyArray<{ readonly value: PingSidebarSort; readonly label: string }> {
  return [
    { value: "recent", label: m(msg("Most recent")) },
    { value: "name", label: m(msg("A to Z")) },
    { value: "priority", label: m(msg("Mentions, then unread")) },
  ];
}

/**
 * Builds the Ping inbox view model for `apps/mobile-nitro`.
 *
 * When every Ping 0.5.0 flag is off, delegates directly to `mobilePingList` so behavior and UI
 * match `main` identically.
 */
export function buildNitroPingList(input: {
  readonly rows: readonly PingRow[];
  readonly overview: TeamRelayChatOverview;
  readonly layout: PingLayout;
  readonly synced: SyncedNitroPingSidebar | null;
  readonly flags: NitroPingFlags;
  readonly isOrgAdmin: boolean;
  readonly filter: string;
  readonly query: string;
  readonly now: number;
  readonly revealed: ReadonlySet<string>;
  readonly activity: PingActivity;
  readonly recent: ReturnType<PingActivity["read"]>;
  readonly m: M;
  readonly setFilter: (id: string) => void;
  readonly change: (layout: PingLayout) => void;
  readonly editor: NitroSectionEdit | null;
  readonly edit: (editor: NitroSectionEdit | null) => void;
  readonly directory: () => void;
  readonly mute: (row: PingRow) => void;
  readonly markAllRead: () => void;
  readonly openEmojiAdmin: () => void;
  readonly openSearch?: (() => void) | undefined;
  readonly openSwitcher?: (() => void) | undefined;
  readonly openNotifySettings?: (() => void) | undefined;
  readonly draftConversations?: ReadonlySet<string> | undefined;
  readonly linkPreviewsSetting?:
    | {
        readonly enabled: boolean;
        readonly disabled: boolean;
        readonly toggle: () => void;
      }
    | undefined;
}) {
  const {
    rows,
    overview,
    layout,
    synced,
    flags,
    isOrgAdmin,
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
  } = input;

  // Normalize filter BEFORE checking `!anyFlagOn`, so turning off the switch of the open view
  // returns to "all" instead of leaving an empty inbox.
  const draftsViewOn = flags.drafts || flags.scheduledSend;
  let filter = query.trim() ? "all" : input.filter;
  if (filter === "activity" && !flags.activity) filter = "all";
  if (filter === "mentions" && flags.activity) filter = "activity";
  if (filter === "later" && !flags.later) filter = "all";
  if (filter === "saved" && flags.later) filter = "later";
  if (filter === "sent" && draftsViewOn) filter = "drafts";
  if (filter === "files" && !flags.files) filter = "all";
  if (filter === "people-directory" && !flags.directory) filter = "all";

  const anyFlagOn =
    flags.sidebar ||
    flags.activity ||
    flags.threads ||
    flags.later ||
    flags.drafts ||
    flags.scheduledSend ||
    flags.files ||
    flags.linkPreviews ||
    flags.shortcuts ||
    flags.emoji ||
    flags.huddles ||
    flags.search ||
    flags.directory ||
    flags.notifications;

  if (!anyFlagOn) {
    const legacy = mobilePingList({
      rows,
      overview,
      layout,
      filter,
      query,
      activity,
      recent,
      m,
      setFilter,
      change,
      editor,
      edit,
      directory: input.directory,
      mute: input.mute,
    });
    return {
      ...legacy,
      sections: legacy.sections.map((section) => ({
        ...section,
        inactive: 0,
        revealed: false,
      })) as ReadonlyArray<NitroPingSectionView>,
      sidebarOptions: [] as ReadonlyArray<NitroSidebarOptionItem>,
      unreadOnlyActive: false,
      clearUnreadOnly: () => undefined,
      activeCustomView: null as
        | "activity"
        | "threads"
        | "later"
        | "drafts"
        | "files"
        | "people-directory"
        | null,
    };
  }

  const valid = !!editor && (editor.remove || validSectionName(layout, editor.name, editor.id));
  const submit = () => {
    if (!editor || !valid) return;
    change(
      editor.remove && editor.id
        ? removeSection(layout, editor.id)
        : saveSection(
            layout,
            editor.id ?? newClientOperationId(),
            editor.name,
            editor.key,
            flags.sidebar ? (editor.emoji?.trim() ?? "") : undefined,
          ),
    );
    edit(null);
    setFilter("all");
  };

  const unread = rows.filter((row) => row.joined && !row.archived && isPingRowUnread(row));
  const mentions = unread.filter((row) => row.mentionCount > 0);
  const mutedCount = rows.filter((row) => row.muted && !row.archived).length;

  const shortcuts = [
    { id: "all", title: m(msg("All conversations")) },
    { id: "unread", title: m(msg("Unreads")) + " · " + unread.length },
    flags.activity
      ? { id: "activity", title: m(msg("Activity")) }
      : { id: "mentions", title: m(msg("Unread mentions")) + " · " + mentions.length },
    { id: "threads", title: m(msg("Threads")) },
    flags.later ? { id: "later", title: m(msg("Later")) } : { id: "saved", title: m(msg("Saved")) },
    draftsViewOn
      ? { id: "drafts", title: m(msg("Drafts & sent")) }
      : { id: "drafts", title: m(msg("Drafts")) + " · " + recent.drafts.length },
    ...(draftsViewOn ? [] : [{ id: "sent", title: m(msg("Sent this session")) }]),
    ...(flags.files ? [{ id: "files", title: m(msg("Files")) }] : []),
    ...(flags.directory ? [{ id: "people-directory", title: m(msg("People directory")) }] : []),
    { id: "agents", title: m(msg("Agent sessions")) },
  ];

  const actions: PingMenuChoice[] = [
    ...shortcuts.map((item) => ({ ...item, select: () => setFilter(item.id) })),
    ...(flags.search && input.openSearch
      ? [{ id: "search-messages", title: m(msg("Search messages")), select: input.openSearch }]
      : []),
    ...(flags.search && input.openSwitcher
      ? [{ id: "switcher", title: m(msg("Jump to conversation")), select: input.openSwitcher }]
      : []),
    ...(flags.notifications && input.openNotifySettings
      ? [
          {
            id: "notify-settings",
            title: m(msg("Notification settings")),
            select: input.openNotifySettings,
          },
        ]
      : []),
    { id: "directory", title: m(msg("Directories")), select: input.directory },
    { id: "new", title: m(msg("Create section")), select: () => edit({ name: "", emoji: "" }) },
    ...(flags.shortcuts
      ? [{ id: "mark-all-read", title: m(msg("Mark all as read")), select: input.markAllRead }]
      : []),
    ...(flags.emoji && isOrgAdmin
      ? [{ id: "custom-emoji", title: m(msg("Custom emoji")), select: input.openEmojiAdmin }]
      : []),
  ];

  const title =
    shortcuts.find((entry) => entry.id === filter)?.title ?? m(msg("All conversations"));
  const labels = {
    channels: m(msg("Channels")),
    dms: m(msg("Direct messages")),
    confidential: m(msg("Confidential")),
    pinned: m(msg("Starred")),
    muted: m(msg("Muted")),
    archived: m(msg("Archived")),
    custom: "",
  };

  const activeCustomView:
    | "activity"
    | "threads"
    | "later"
    | "drafts"
    | "files"
    | "people-directory"
    | null =
    filter === "activity" && flags.activity
      ? "activity"
      : filter === "threads" && flags.threads
        ? "threads"
        : filter === "later" && flags.later
          ? "later"
          : filter === "drafts" && draftsViewOn
            ? "drafts"
            : filter === "files" && flags.files
              ? "files"
              : filter === "people-directory" && flags.directory
                ? "people-directory"
                : null;

  const grouped = filter === "all" || filter === "unread" || filter === "mentions";
  const list = filter === "unread" ? unread : filter === "mentions" ? mentions : rows;
  const draftKeys = input.draftConversations ?? new Set(recent.drafts.map((entry) => entry.key));
  const groups = grouped
    ? groupPingRows(list, layout, {
        searching: !!query.trim() || filter !== "all",
        view: synced
          ? {
              settings: synced.settings,
              now,
              activityKnown: overview.activityKnown === true,
              drafts: draftKeys,
              revealed,
            }
          : undefined,
      })
    : [];

  const destinations: readonly PingDestination[] =
    activeCustomView !== null
      ? []
      : filter === "agents"
        ? sharedThreadRows(overview)
        : filter === "drafts" || filter === "sent" || filter === "threads"
          ? recent[filter]
          : [];
  const titles = new Map(rows.filter((row) => row.joined).map((row) => [row.key, row.title]));
  const links = destinations.flatMap((item) => {
    const label =
      "title" in item && typeof item.title === "string" ? item.title : titles.get(item.key);
    if (!label) return [];
    const excerpt = item.key.startsWith("c:")
      ? ""
      : (item.excerpt ??
        activity.drafts.get(item.rootId ? item.key + "/" + item.rootId : item.key)?.text ??
        "");
    return [{ ...item, title: label, excerpt }];
  });

  // Sidebar-level options menu (synced preferences when `sidebar` is on, plus shortcuts/emoji).
  const sidebarOptions: NitroSidebarOptionItem[] = [];
  if (synced) {
    const { entries, settings, update } = synced;
    const { prefs } = settings;
    sidebarOptions.push(
      {
        id: "opt:unreadOnly",
        title: m(msg("Unread only")),
        group: m(msg("Filter")),
        on: prefs.unreadOnly,
        select: () => update(prefsChange(entries, { unreadOnly: !prefs.unreadOnly })),
      },
      {
        id: "opt:showMuted",
        title: mutedCount ? m(msg`Show muted (${{ count: mutedCount }})`) : m(msg("Show muted")),
        group: m(msg("Filter")),
        on: prefs.showMuted,
        select: () => update(prefsChange(entries, { showMuted: !prefs.showMuted })),
      },
      {
        id: "sort:default",
        title: m(msg("Default")),
        group: m(msg("Sort")),
        on: prefs.sort === undefined,
        select: () => update(sortChanges(entries, rows, null, undefined)),
      },
      ...sortChoices(m).map((choice) => ({
        id: `sort:${choice.value}`,
        title: choice.label,
        group: m(msg("Sort")),
        on: prefs.sort === choice.value,
        select: () => update(sortChanges(entries, rows, null, choice.value)),
      })),
      ...inactiveChoices(prefs.hideInactiveDays, m).map((choice) => ({
        id: `inactive:${choice.value}`,
        title: choice.label,
        group: m(msg("Hide inactive")),
        on: prefs.hideInactiveDays === choice.value,
        select: () => update(prefsChange(entries, { hideInactiveDays: choice.value })),
      })),
    );
  }
  if (flags.search && input.openSearch) {
    sidebarOptions.push({
      id: "act:search",
      title: m(msg("Search messages")),
      group: m(msg("Actions")),
      select: input.openSearch,
    });
  }
  if (flags.search && input.openSwitcher) {
    sidebarOptions.push({
      id: "act:switcher",
      title: m(msg("Jump to conversation")),
      group: m(msg("Actions")),
      select: input.openSwitcher,
    });
  }
  if (flags.shortcuts) {
    sidebarOptions.push({
      id: "act:markAllRead",
      title: m(msg("Mark all as read")),
      group: m(msg("Actions")),
      select: input.markAllRead,
    });
  }
  if (flags.sidebar) {
    sidebarOptions.push({
      id: "act:newSection",
      title: m(msg("Create section")),
      group: m(msg("Actions")),
      select: () => edit({ name: "", emoji: "" }),
    });
  }
  if (flags.notifications && input.openNotifySettings) {
    sidebarOptions.push({
      id: "opt:notifySettings",
      title: m(msg("Notification settings")),
      group: m(msg("Preferences")),
      select: input.openNotifySettings,
    });
  }
  if (flags.linkPreviews && input.linkPreviewsSetting && !input.linkPreviewsSetting.disabled) {
    sidebarOptions.push({
      id: "opt:linkPreviews",
      title: m(msg("Show link previews")),
      group: m(msg("Preferences")),
      on: input.linkPreviewsSetting.enabled,
      select: input.linkPreviewsSetting.toggle,
    });
  }
  if (flags.emoji && isOrgAdmin) {
    sidebarOptions.push({
      id: "act:customEmoji",
      title: m(msg("Custom emoji")),
      group: m(msg("Actions")),
      select: input.openEmojiAdmin,
    });
  }

  const sections: ReadonlyArray<NitroPingSectionView> = groups.map((group) => {
    const { id } = group;
    const index = layout.custom.findIndex((section) => section.id === id);
    const baseName = group.name ?? labels[group.kind];
    const name = group.emoji ? `${group.emoji} ${baseName}` : baseName;
    const options: PingMenuChoice[] = [];

    if (synced && group.kind !== "archived" && group.kind !== "muted") {
      const { entries, settings, update } = synced;
      const own = settings.sections.get(id);
      options.push(
        {
          id: "sort:inherit",
          title:
            own?.sort === undefined
              ? `✓ ${m(msg("Sort: Same as sidebar"))}`
              : m(msg("Sort: Same as sidebar")),
          select: () => update(sortChanges(entries, rows, id, undefined)),
        },
        ...sortChoices(m).map((choice) => ({
          id: `sort:${choice.value}`,
          title:
            own?.sort === choice.value
              ? `✓ ${m(msg`Sort: ${{ label: choice.label }}`)}`
              : m(msg`Sort: ${{ label: choice.label }}`),
          select: () => update(sortChanges(entries, rows, id, choice.value)),
        })),
        {
          id: "filter:inherit",
          title:
            own?.filter === undefined
              ? `✓ ${m(msg("Show: Same as sidebar"))}`
              : m(msg("Show: Same as sidebar")),
          select: () => update(sectionSettingsChange(entries, id, { filter: undefined })),
        },
        {
          id: "filter:all",
          title:
            own?.filter === "all"
              ? `✓ ${m(msg("Show: All conversations"))}`
              : m(msg("Show: All conversations")),
          select: () => update(sectionSettingsChange(entries, id, { filter: "all" })),
        },
        {
          id: "filter:unread",
          title:
            own?.filter === "unread"
              ? `✓ ${m(msg("Show: Unread only"))}`
              : m(msg("Show: Unread only")),
          select: () => update(sectionSettingsChange(entries, id, { filter: "unread" })),
        },
      );
      if (group.kind !== "pinned") {
        const ownDays = own?.hideInactiveDays;
        const isInherit = ownDays === undefined || ownDays === "default";
        options.push(
          {
            id: "inactive:inherit",
            title: isInherit
              ? `✓ ${m(msg("Hide inactive: Same as sidebar"))}`
              : m(msg("Hide inactive: Same as sidebar")),
            select: () =>
              update(sectionSettingsChange(entries, id, { hideInactiveDays: undefined })),
          },
          ...inactiveChoices(ownDays, m).map((choice) => ({
            id: `inactive:${choice.value}`,
            title:
              !isInherit && ownDays === choice.value
                ? `✓ ${m(msg`Hide inactive: ${{ label: choice.label }}`)}`
                : m(msg`Hide inactive: ${{ label: choice.label }}`),
            select: () =>
              update(sectionSettingsChange(entries, id, { hideInactiveDays: choice.value })),
          })),
        );
      }
    }

    if (index !== -1) {
      const rawSection = layout.custom[index]!;
      options.push({
        id: "rename",
        title: m(msg("Rename section")),
        select: () => edit({ id, name: rawSection.name, emoji: rawSection.emoji ?? "" }),
      });
      if (index > 0) {
        options.push({
          id: "up",
          title: m(msg("Move up")),
          select: () => change(reorderSection(layout, id, -1)),
        });
      }
      if (index < layout.custom.length - 1) {
        options.push({
          id: "down",
          title: m(msg("Move down")),
          select: () => change(reorderSection(layout, id, 1)),
        });
      }
      options.push({
        id: "remove",
        title: m(msg("Remove section")),
        select: () => edit({ id, name: rawSection.name, remove: true }),
      });
    }

    return {
      ...group,
      name,
      options,
      toggle: () => change(toggleSection(layout, id)),
    };
  });

  const rowMenu = (row: PingRow, section?: NitroPingSectionView): PingMenuChoice[] => {
    if (!row.joined || row.archived) return [];
    const { key } = row;
    const muteItem: PingMenuChoice = {
      id: "mute",
      title: row.muted ? m(msg("Unmute")) : m(msg("Mute and hide")),
      select: () => input.mute(row),
    };
    if (row.muted) return [muteItem];
    const move = (destination: string | null) => change(moveConversation(layout, key, destination));
    const starred = layout.pinnedConversations.includes(key);
    const custom = layout.custom.find((candidate) => candidate.keys.includes(key));

    const reorderItems: PingMenuChoice[] = [];
    if (synced && section && section.rows.length > 1) {
      const listed = section.rows.map((candidate) => candidate.key);
      const pos = listed.indexOf(key);
      const targetSection =
        section.kind === "pinned" ? "pinned" : section.kind === "custom" ? section.id : null;
      if (pos > 0) {
        const above = listed[pos - 1] ?? null;
        reorderItems.push({
          id: "row-up",
          title: m(msg("Move up")),
          select: () =>
            synced.update(placeConversation(synced.entries, key, targetSection, listed, above)),
        });
      }
      if (pos >= 0 && pos < listed.length - 1) {
        const above = listed[pos + 2] ?? null;
        reorderItems.push({
          id: "row-down",
          title: m(msg("Move down")),
          select: () =>
            synced.update(placeConversation(synced.entries, key, targetSection, listed, above)),
        });
      }
    }

    return [
      {
        id: "pin",
        title: starred ? m(msg("Remove from Starred")) : m(msg("Move to Starred")),
        select: () => move(starred ? null : "pinned"),
      },
      ...layout.custom
        .filter((candidate) => candidate !== custom)
        .map(({ name: sectionName, emoji: sectionEmoji, id }) => ({
          id,
          title: m(
            msg`Move to ${{ name: sectionEmoji ? `${sectionEmoji} ${sectionName}` : sectionName }}`,
          ),
          select: () => move(id),
        })),
      {
        id: "new",
        title: m(msg("Create new section")),
        select: () => edit({ name: "", emoji: "", key }),
      },
      ...(custom
        ? [{ id: "remove", title: m(msg("Remove from section")), select: () => move(null) }]
        : []),
      ...reorderItems,
      muteItem,
    ];
  };

  return {
    actions,
    submit,
    valid,
    confirm: editor?.remove ? m(msg("Remove section")) : m(msg("Save")),
    label: editor?.remove
      ? m(msg("Conversations will return to their original lists."))
      : m(msg("Section name")),
    title,
    links,
    filter,
    grouped,
    sections,
    rowMenu,
    sidebarOptions,
    unreadOnlyActive: synced?.settings.prefs.unreadOnly === true,
    clearUnreadOnly: () => {
      if (synced) synced.update(prefsChange(synced.entries, { unreadOnly: false }));
    },
    activeCustomView,
  };
}
