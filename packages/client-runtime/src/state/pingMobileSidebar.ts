import { pingSidebarRows, type PingRow } from "./teamRelayMessaging.ts";
import type { PingStateEntries, PingStateUpdate } from "@t3tools/contracts/pingState";
import { groupPingRows, type PingSidebarView, type mobilePingList } from "./pingSidebar.ts";
import { importChanges, readPingSidebar } from "./pingSidebarDocument.ts";
import type { MessagingConversationPrefs } from "./teamRelayMessagingActions.ts";
import { messagingLayout } from "./teamRelayMessagingPrefs.ts";

type Entries = PingStateEntries<"sidebar">;

/** The legacy phone file has global pins and mutes, but sections already belong to one account. */
export function phoneSidebarImport(
  entries: Entries,
  device: MessagingConversationPrefs,
  scope: string,
  conversations: ReadonlySet<string>,
  mode: "all" | "layout" | "mutes" = "all",
): PingStateUpdate {
  const layout = messagingLayout(device, scope);
  const pins = layout.pinnedConversations.filter((key) => conversations.has(key));
  const muted = [...conversations].filter((key) => device.notifyOverrides[key] === "nothing");
  const changes = importChanges(entries, { ...layout, pinnedConversations: pins }, muted);
  return {
    doc: "sidebar",
    import: true,
    changes: changes.filter(
      ({ id }) =>
        !Object.hasOwn(entries, id) &&
        (mode === "all" || id.startsWith("mute:") === (mode === "mutes")),
    ),
  };
}

/** Overlay the server's choices for display and notification delivery without rewriting the file. */
export function phoneSidebar(
  device: MessagingConversationPrefs,
  scope: string,
  entries: Entries | null,
  syncLayout = true,
) {
  if (!entries) return { prefs: device, layout: messagingLayout(device, scope), settings: null };
  const { layout, settings } = readPingSidebar(entries);
  const notifyOverrides = { ...device.notifyOverrides };
  for (const [key, muted] of settings.muted) {
    if (muted) notifyOverrides[key] = "nothing";
    else if (notifyOverrides[key] === "nothing") delete notifyOverrides[key];
  }
  return {
    layout: syncLayout ? layout : messagingLayout(device, scope),
    settings: syncLayout ? settings : null,
    prefs: {
      ...device,
      ...(syncLayout ? { pinnedConversations: layout.pinnedConversations } : {}),
      notifyOverrides,
    },
  };
}

/** Keep the mobile menu callbacks and labels. Apply shared visibility and sorting before folding. */
export function phoneSections(
  list: ReturnType<typeof mobilePingList>,
  input: Parameters<typeof mobilePingList>[0],
  view: PingSidebarView | null,
) {
  if (!view || list.filter !== "all" || input.query.trim()) return list.sections;
  const groups = new Map(
    groupPingRows(input.rows, input.layout, { searching: false, view }).map((g) => [g.id, g]),
  );
  return list.sections.flatMap((section) => {
    const group = groups.get(section.id);
    return group ? [{ ...section, ...group, name: section.name }] : [];
  });
}

export function phoneInboxRows(
  overview: Parameters<typeof pingSidebarRows>[0],
  rows: readonly PingRow[],
  pings: Readonly<Record<string, number>> | undefined,
  selected: string | null,
) {
  // pingInbox has already folded live pings into lastActivityAt. Compare against the unmodified overview.
  const visible = new Map(
    pingSidebarRows(overview, {}, selected, pings).map((row) => [row.key, row]),
  );
  return rows.flatMap((row) => {
    const shared = visible.get(row.key);
    if (!shared) return [];
    return [
      {
        ...row,
        fresh: shared.fresh,
        unreadCount: shared.unreadCount,
        mentionCount: shared.mentionCount,
        badge: row.key === selected ? "" : row.badge || (shared.fresh ? "•" : ""),
      },
    ];
  });
}
