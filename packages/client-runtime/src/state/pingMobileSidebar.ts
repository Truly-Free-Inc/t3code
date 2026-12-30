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
): PingStateUpdate {
  const layout = messagingLayout(device, scope);
  const pins = layout.pinnedConversations.filter((key) => conversations.has(key));
  const muted = [...conversations].filter((key) => device.notifyOverrides[key] === "nothing");
  const changes = importChanges(entries, { ...layout, pinnedConversations: pins }, muted);
  return {
    doc: "sidebar",
    import: true,
    changes: [
      ...changes,
      ...pins.flatMap((key, order) =>
        Object.hasOwn(entries, "star:" + key) || Object.hasOwn(entries, "place:" + key)
          ? []
          : [{ id: `order:${key}` as const, value: { order } }],
      ),
    ].filter(({ id }) => !Object.hasOwn(entries, id)),
  };
}

/** Overlay the server's choices for display and notification delivery without rewriting the file. */
export function phoneSidebar(
  device: MessagingConversationPrefs,
  scope: string,
  entries: Entries | null,
) {
  if (!entries) return { prefs: device, layout: messagingLayout(device, scope), settings: null };
  const { layout, settings } = readPingSidebar(entries);
  const notifyOverrides = { ...device.notifyOverrides };
  for (const [key, muted] of settings.muted) {
    if (muted) notifyOverrides[key] = "nothing";
    else if (notifyOverrides[key] === "nothing") delete notifyOverrides[key];
  }
  return {
    layout,
    settings,
    prefs: { ...device, pinnedConversations: layout.pinnedConversations, notifyOverrides },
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
