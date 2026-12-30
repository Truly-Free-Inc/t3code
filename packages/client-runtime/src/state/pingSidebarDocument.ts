import {
  pingStateValue,
  type PingSidebarConversation,
  type PingSidebarPrefs,
  type PingSidebarSection,
  type PingSidebarSort,
  type PingStateChange,
  type PingStateEntries,
} from "@t3tools/contracts/pingState";

import {
  sectionAssignments,
  type PingLayout,
  type PingSectionSettings,
  type PingSidebarItem,
  type PingSidebarSettings,
} from "./pingSidebar.ts";

/**
 * The one place that turns the synced `sidebar` document into the layout the sidebar draws, and
 * edits of that layout into changes to the document. A removed entry counts as held: another
 * computer took it away on purpose.
 */
type Entries = PingStateEntries<"sidebar">;
type Change = PingStateChange<"sidebar">;
export type PingSidebarChanges = ReadonlyArray<Change>;

/** The sections that are always there, by their id in the layout and in the document. */
const BUILT_IN: Readonly<Record<string, string>> = {
  pinned: "starred",
  channels: "channels",
  dms: "dms",
  confidential: "confidential",
  muted: "muted",
};
const BUILT_IN_BY_DOCUMENT_ID = new Map(
  Object.entries(BUILT_IN).map(([id, documentId]) => [documentId, id]),
);
/** Muted starts folded, as it does on a device that never synced. */
const startsCollapsed = (id: string) => id === "muted";

const DEFAULT_PREFS: PingSidebarPrefs = {
  hideInactiveDays: "never",
  unreadOnly: false,
  showMuted: true,
};

const sectionEntryId = (id: string) => `section:${BUILT_IN[id] ?? id}` as const;
const conversationEntryId = (key: string) => `conversation:${key}` as const;
const sectionAt = (entries: Entries, id: string) => pingStateValue(entries, sectionEntryId(id));
const conversationAt = (entries: Entries, key: string) =>
  pingStateValue(entries, conversationEntryId(key));
const isHeld = (entries: Entries, id: string) => Object.hasOwn(entries, id);

export interface PingSidebar {
  readonly layout: PingLayout;
  readonly settings: PingSidebarSettings;
}

/** What the document says, as the sidebar draws it. */
export function readPingSidebar(entries: Entries): PingSidebar {
  const custom: { id: string; order: number; section: PingSidebarSection; keys: string[] }[] = [];
  const collapsed: string[] = [];
  const sections = new Map<string, PingSectionSettings>();
  const homes = new Map<string, string>();
  const pinnedConversations: string[] = [];
  const placed = new Map<string, number>();
  const muted = new Map<string, boolean>();
  for (const entryId of Object.keys(entries)) {
    if (entryId.startsWith("section:")) {
      const documentId = entryId.slice("section:".length);
      const section = pingStateValue(entries, `section:${documentId}`);
      if (!section) continue;
      const builtIn = BUILT_IN_BY_DOCUMENT_ID.get(documentId);
      const id = builtIn ?? documentId;
      if (!builtIn) custom.push({ id, order: section.order, section, keys: [] });
      if (section.collapsed ?? startsCollapsed(id)) collapsed.push(id);
      sections.set(id, section);
    } else if (entryId.startsWith("conversation:")) {
      const key = entryId.slice("conversation:".length);
      const conversation = conversationAt(entries, key);
      if (!conversation) continue;
      if (conversation.starred) pinnedConversations.push(key);
      else if (conversation.sectionId) homes.set(key, conversation.sectionId);
      if (conversation.order !== undefined) placed.set(key, conversation.order);
      if (conversation.muted !== undefined) muted.set(key, conversation.muted);
    }
  }
  if (!sections.has("muted")) collapsed.push("muted");
  // Two computers can give two sections one number; the id then keeps the order the same on both.
  custom.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  const byId = new Map(custom.map((section) => [section.id, section]));
  // One whose section was removed goes back to its own list.
  for (const [key, id] of homes) byId.get(id)?.keys.push(key);
  return {
    layout: {
      custom: custom.map(({ id, section: { name, emoji }, keys }) => ({
        id,
        name,
        ...(emoji ? { emoji } : {}),
        keys,
      })),
      collapsed,
      pinnedConversations,
    },
    settings: {
      prefs: pingStateValue(entries, "prefs") ?? DEFAULT_PREFS,
      sections,
      placed,
      muted,
    },
  };
}

/** The numbers that put `ids` in this order, changing as few of the held ones as it takes. */
function orderNumbers(
  ids: ReadonlyArray<string>,
  held: ReadonlyMap<string, number>,
): Map<string, number> {
  const changed = new Map<string, number>();
  let last: number | null = null;
  for (const [index, id] of ids.entries()) {
    const current = held.get(id);
    if (current !== undefined && (last === null || current > last)) {
      last = current;
      continue;
    }
    const before: number = last ?? 0;
    const after = ids
      .slice(index + 1)
      .map((later) => held.get(later))
      .find((order) => order !== undefined && (last === null || order > last));
    const between: number =
      after === undefined ? before + 1 : last === null ? after - 1 : (before + after) / 2;
    // No number is left between the two, so everything is numbered again.
    if (after !== undefined && last !== null && (between <= last || between >= after))
      return new Map(ids.map((each, position) => [each, position + 1]));
    changed.set(id, between);
    last = between;
  }
  return changed;
}

/** The changed fields over what is held; `undefined` takes one away, and nothing left is `null`. */
function conversationChange(
  entries: Entries,
  key: string,
  patch: {
    readonly [Field in keyof PingSidebarConversation]?: PingSidebarConversation[Field] | undefined;
  },
): Change {
  const merged = { ...conversationAt(entries, key), ...patch };
  const value: PingSidebarConversation = {
    ...(merged.sectionId ? { sectionId: merged.sectionId } : {}),
    ...(merged.order === undefined ? {} : { order: merged.order }),
    ...(merged.starred ? { starred: true } : {}),
    ...(merged.muted === undefined ? {} : { muted: merged.muted }),
  };
  return {
    id: conversationEntryId(key) as Extract<Change, { id: `conversation:${string}` }>["id"],
    value: Object.keys(value).length > 0 ? value : null,
  };
}

function sectionChange(
  entries: Entries,
  id: string,
  patch: { readonly [Field in keyof PingSidebarSection]?: PingSidebarSection[Field] | undefined },
): Change {
  const merged = { name: "", order: 0, ...sectionAt(entries, id), ...patch };
  const { name = "", order = 0, emoji, sort, filter, hideInactiveDays, collapsed } = merged;
  return {
    id: sectionEntryId(id) as Extract<Change, { id: `section:${string}` }>["id"],
    value: {
      name,
      order,
      ...(emoji ? { emoji } : {}),
      ...(sort ? { sort } : {}),
      ...(filter ? { filter } : {}),
      ...(hideInactiveDays === undefined ? {} : { hideInactiveDays }),
      ...(collapsed === undefined ? {} : { collapsed }),
    },
  };
}

const home = (assignment: string | undefined) =>
  assignment === "pinned"
    ? { starred: true, sectionId: undefined }
    : { starred: undefined, sectionId: assignment };

/** What an edit from `before` to `after` changes in the document; only what the edit touched. */
export function layoutChanges(
  entries: Entries,
  before: PingLayout,
  after: PingLayout,
): PingSidebarChanges {
  const changes: Change[] = [];
  const kept = new Set(after.custom.map((section) => section.id));
  const previous = new Map(before.custom.map((section) => [section.id, section]));
  for (const { id } of before.custom)
    if (!kept.has(id)) changes.push({ ...sectionChange(entries, id, {}), value: null } as Change);

  const orders = new Map<string, number>();
  for (const { id } of after.custom) {
    const order = sectionAt(entries, id)?.order;
    if (order !== undefined) orders.set(id, order);
  }
  const reordered = orderNumbers(
    after.custom.map((section) => section.id),
    orders,
  );
  const folded = { before: new Set(before.collapsed), after: new Set(after.collapsed) };
  for (const id of [...Object.keys(BUILT_IN), ...kept]) {
    const section = after.custom.find((candidate) => candidate.id === id);
    const old = previous.get(id);
    const renamed = section && (section.name !== old?.name || section.emoji !== old.emoji);
    const refolded = folded.before.has(id) !== folded.after.has(id);
    const order = reordered.get(id);
    if (!renamed && !refolded && order === undefined) continue;
    changes.push(
      sectionChange(entries, id, {
        ...(renamed ? { name: section.name, emoji: section.emoji } : {}),
        ...(refolded ? { collapsed: folded.after.has(id) } : {}),
        ...(order === undefined ? {} : { order }),
      }),
    );
  }

  const from = sectionAssignments(before);
  const to = sectionAssignments(after);
  for (const key of new Set([...from.keys(), ...to.keys()]))
    if (from.get(key) !== to.get(key))
      changes.push(conversationChange(entries, key, { ...home(to.get(key)), order: undefined }));
  return changes;
}

/**
 * Puts `key` into `section` (null for its own list) just above `above`, or at the end. `listed`
 * is that section's conversations as they show, so the ones above it keep their places too.
 */
export function placeConversation(
  entries: Entries,
  layout: PingLayout,
  key: string,
  section: string | null,
  listed: ReadonlyArray<string>,
  above: string | null,
): PingSidebarChanges {
  const others = listed.filter((entry) => entry !== key);
  const index = above === null ? -1 : others.indexOf(above);
  const at = index === -1 ? others.length : index;
  const held = new Map<string, number>();
  for (const entry of others) {
    const order = conversationAt(entries, entry)?.order;
    if (order !== undefined) held.set(entry, order);
  }
  const sequence = [
    ...others.slice(0, at),
    key,
    ...others.slice(at).filter((entry) => held.has(entry)),
  ];
  const numbers = orderNumbers(sequence, held);
  const moved = (sectionAssignments(layout).get(key) ?? null) !== section;
  return Array.from(numbers, ([entry, order]) =>
    conversationChange(entries, entry, {
      ...(entry === key && moved ? home(section ?? undefined) : {}),
      order,
    }),
  );
}

export const mutedChange = (entries: Entries, key: string, muted: boolean): PingSidebarChanges => [
  conversationChange(entries, key, { muted }),
];

export function prefsChange(
  entries: Entries,
  patch: Partial<Omit<PingSidebarPrefs, "sort">>,
): PingSidebarChanges {
  return [
    { id: "prefs", value: { ...(pingStateValue(entries, "prefs") ?? DEFAULT_PREFS), ...patch } },
  ];
}

export const sectionSettingsChange = (
  entries: Entries,
  id: string,
  patch: {
    readonly filter?: PingSectionSettings["filter"] | undefined;
    readonly hideInactiveDays?: PingSectionSettings["hideInactiveDays"] | undefined;
  },
): PingSidebarChanges => [sectionChange(entries, id, patch)];

/**
 * Sorts one section, or with `null` every section that has no sort of its own. The order someone
 * dragged those conversations into goes, or the sort would seem to do nothing.
 */
export function sortChanges(
  entries: Entries,
  rows: ReadonlyArray<Pick<PingSidebarItem, "key" | "section">>,
  id: string | null,
  sort: PingSidebarSort | undefined,
): PingSidebarChanges {
  const { layout, settings } = readPingSidebar(entries);
  const assignments = sectionAssignments(layout);
  const sorted = (section: string) =>
    id === null ? settings.sections.get(section)?.sort === undefined : section === id;
  const { sort: _held, ...prefs } = settings.prefs;
  return [
    id === null
      ? { id: "prefs", value: { ...prefs, ...(sort ? { sort } : {}) } }
      : sectionChange(entries, id, { sort }),
    ...rows
      .filter(
        ({ key, section }) => settings.placed.has(key) && sorted(assignments.get(key) ?? section),
      )
      .map(({ key }) => conversationChange(entries, key, { order: undefined })),
  ];
}

const LEADING_EMOJI =
  /^(\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}\u{200D}\p{Extended_Pictographic}]*)\s+(?=\S)/u;

/** "🎨 Design" as this device's sections had it, with the emoji on its own. */
function splitSectionEmoji(name: string): { readonly name: string; readonly emoji?: string } {
  const emoji = LEADING_EMOJI.exec(name);
  return emoji?.[1] ? { name: name.slice(emoji[0].length), emoji: emoji[1] } : { name };
}

/**
 * This device's own layout and mutes for a document that may already hold some: only what it
 * doesn't know, each on the condition that it still doesn't when the change arrives.
 */
export function importChanges(
  entries: Entries,
  device: PingLayout,
  mutedHere: ReadonlyArray<string>,
): PingSidebarChanges {
  const { layout } = readPingSidebar(entries);
  const byName = new Map(layout.custom.map(({ id, name }) => [name.toLowerCase(), id]));
  const changes: Change[] = [];
  const sectionIds = new Map<string, string>();
  let order = Math.max(0, ...layout.custom.map(({ id }) => sectionAt(entries, id)?.order ?? 0));
  for (const section of device.custom) {
    const { name, emoji } = splitSectionEmoji(section.name);
    const same = byName.get(name.toLowerCase());
    if (same !== undefined) sectionIds.set(section.id, same);
    else if (isHeld(entries, sectionEntryId(section.id))) {
      // Renamed elsewhere it is still that section; removed elsewhere it stays removed.
      if (sectionAt(entries, section.id)) sectionIds.set(section.id, section.id);
    } else {
      sectionIds.set(section.id, section.id);
      byName.set(name.toLowerCase(), section.id);
      const collapsed = device.collapsed.includes(section.id);
      changes.push(
        sectionChange(entries, section.id, {
          name,
          emoji,
          order: ++order,
          ...(collapsed ? { collapsed } : {}),
        }),
      );
    }
  }
  for (const id of Object.keys(BUILT_IN)) {
    const collapsed = device.collapsed.includes(id);
    if (collapsed !== startsCollapsed(id) && !isHeld(entries, sectionEntryId(id)))
      changes.push(sectionChange(entries, id, { collapsed }));
  }
  const homes = sectionAssignments(device);
  const muted = new Set(mutedHere);
  for (const key of new Set([...homes.keys(), ...muted])) {
    if (isHeld(entries, conversationEntryId(key))) continue;
    const assignment = homes.get(key);
    const section =
      assignment === "pinned" || assignment === undefined ? assignment : sectionIds.get(assignment);
    const change = conversationChange(entries, key, {
      ...home(section),
      ...(muted.has(key) ? { muted: true } : {}),
    });
    if (change.value) changes.push(change);
  }
  return changes.map((change) => ({ ...change, expectedUpdatedAt: null }));
}
