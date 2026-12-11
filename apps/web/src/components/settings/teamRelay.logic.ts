import type {
  TeamRelayComplianceDirectory,
  TeamRelayHoldSpec,
  TeamRelayOrgRole,
  TeamRelayPerson,
  TeamRelaySearchFilters,
} from "@t3tools/contracts";

export const isRelayAdmin = (role: TeamRelayOrgRole) => role === "super_admin" || role === "admin";

export const isRelayGuest = (role: TeamRelayOrgRole) =>
  role === "multi_channel_guest" || role === "single_channel_guest";

/**
 * What compliance search can ask for, as the relay's Nostr event kinds (team-relay
 * packages/contracts/src/kinds.ts). Direct messages are kind 9 in a DM channel, so they're messages.
 */
const EVENT_TYPE_KINDS = {
  messages: [9, 11, 1111],
  edits: [31010],
  deletions: [5, 9005],
  reactions: [7],
  threads: [4010, 4011, 31012],
  membership: [9000, 9001, 9021, 9022],
} as const satisfies Record<string, ReadonlyArray<number>>;

export type EventType = keyof typeof EVENT_TYPE_KINDS;

export const EVENT_TYPES = Object.keys(EVENT_TYPE_KINDS) as ReadonlyArray<EventType>;

/** The type a stored event's kind belongs to; null for kinds search results rarely hold. */
export function eventTypeOf(kind: number): EventType | null {
  return (
    EVENT_TYPES.find((type) => (EVENT_TYPE_KINDS[type] as ReadonlyArray<number>).includes(kind)) ??
    null
  );
}

/** A date input's day as the start or end of that UTC day; the relay filters on `received_at`. */
function dayBound(day: string, edge: "start" | "end"): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  return edge === "start" ? `${day}T00:00:00.000Z` : `${day}T23:59:59.999Z`;
}

export interface FilterForm {
  readonly custodians: ReadonlyArray<string>;
  readonly channels: ReadonlyArray<string>;
  readonly from: string;
  readonly to: string;
  /** None picked searches every kind. */
  readonly types: ReadonlyArray<EventType>;
  readonly text: string;
}

export const EMPTY_FILTER_FORM: FilterForm = {
  custodians: [],
  channels: [],
  from: "",
  to: "",
  types: [],
  text: "",
};

/** The relay's search filters for a form, leaving out what's blank. */
export function searchFilters(form: FilterForm): TeamRelaySearchFilters {
  const kinds = form.types.flatMap((type) => EVENT_TYPE_KINDS[type]);
  const channels = form.channels;
  const from = dayBound(form.from, "start");
  const to = dayBound(form.to, "end");
  const text = form.text.trim();
  return {
    ...(form.custodians.length > 0 ? { custodians: form.custodians } : {}),
    ...(channels.length > 0 ? { channels } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(kinds.length > 0 ? { kinds } : {}),
    ...(text ? { text } : {}),
  };
}

export interface HoldForm {
  readonly caseId: string;
  readonly name: string;
  readonly custodians: ReadonlyArray<string>;
  readonly channels: ReadonlyArray<string>;
  readonly query: string;
  readonly from: string;
  readonly to: string;
}

export const EMPTY_HOLD_FORM: HoldForm = {
  caseId: "",
  name: "",
  custodians: [],
  channels: [],
  query: "",
  from: "",
  to: "",
};

/** A new hold from the form; null until it has a case id. */
export function holdSpec(form: HoldForm): TeamRelayHoldSpec | null {
  const caseId = form.caseId.trim();
  if (caseId === "") return null;
  const name = form.name.trim();
  const channels = form.channels;
  const query = form.query.trim();
  const from = dayBound(form.from, "start");
  const to = dayBound(form.to, "end");
  return {
    caseId,
    ...(name ? { name } : {}),
    ...(form.custodians.length > 0 ? { custodians: form.custodians } : {}),
    ...(channels.length > 0 ? { channels } : {}),
    ...(query ? { query } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

/** Who a picker or chip names: a relay person, or a compliance directory entry. */
export type NamedPerson = Pick<TeamRelayPerson, "id" | "displayName">;

/** A person's name for an id the relay gave us; the id itself when we can't see the person. */
export function personName(people: ReadonlyArray<NamedPerson> | null, id: string): string {
  return people?.find((person) => person.id === id)?.displayName ?? id;
}

/**
 * Who signed an event: a relay person holding the key, else a name from chat profiles. Null when
 * neither knows the key.
 */
export function keyOwnerName(
  pubkey: string,
  people: ReadonlyArray<Pick<TeamRelayPerson, "displayName" | "keys">> | null,
  profiles: ReadonlyArray<{ readonly pubkey: string; readonly displayName: string }> | null,
): string | null {
  const person = people?.find((candidate) => candidate.keys.some((key) => key.pubkey === pubkey));
  if (person) return person.displayName;
  return profiles?.find((profile) => profile.pubkey === pubkey)?.displayName ?? null;
}

/** Saves one export file. The relay sends file bytes as base64. */
export function downloadBase64File(filename: string, base64: string): void {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export type DirectoryChannels = TeamRelayComplianceDirectory["channels"] | null;

/** A channel's name from the directory; until it's read, a neutral stand-in, never the id. */
export function channelLabel(channels: DirectoryChannels, id: string, unknown: string): string {
  const channel = channels?.find((candidate) => candidate.id === id);
  return channel ? `#${channel.name}` : unknown;
}
