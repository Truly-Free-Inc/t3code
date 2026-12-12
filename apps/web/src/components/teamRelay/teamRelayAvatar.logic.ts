import type { TeamRelayChatPerson } from "@t3tools/contracts";

type People = ReadonlyArray<TeamRelayChatPerson>;

const indexes = new WeakMap<People, ReadonlyMap<string, TeamRelayChatPerson>>();

function peopleIndex(people: People) {
  let index = indexes.get(people);
  if (!index) {
    index = new Map(people.map((person) => [person.pubkey, person]));
    indexes.set(people, index);
  }
  return index;
}

/**
 * The key one person is known by on every device: the one `members` and `me` use. A message
 * from a second device carries that device's key, so anything per person keys on this instead.
 */
export function personKey(pubkey: string, people: People) {
  return peopleIndex(people).get(pubkey)?.sameAs ?? pubkey;
}

export function personOf(pubkey: string, people: People) {
  const index = peopleIndex(people);
  return index.get(pubkey) ?? index.get(personKey(pubkey, people));
}

/** The person's profile picture, from their main key's profile first, then any other key's. */
export function personPicture(pubkey: string, people: People) {
  const key = personKey(pubkey, people);
  const main = peopleIndex(people).get(key)?.picture;
  if (main) return main;
  return people.find((person) => person.sameAs === key && person.picture)?.picture;
}

/** Solid fills that keep white initials at 4.5:1 or better in light and dark themes. */
export const AVATAR_FILLS = [
  "bg-blue-600",
  "bg-emerald-700",
  "bg-orange-700",
  "bg-violet-600",
  "bg-pink-700",
  "bg-teal-700",
  "bg-amber-700",
  "bg-indigo-600",
  "bg-lime-700",
  "bg-cyan-700",
] as const;

/** One fill per person, the same on every device key. */
export function avatarFill(pubkey: string, people: People) {
  const key = personKey(pubkey, people);
  // FNV-1a plus a final mix: hex keys share long runs, which a plain ×31 hash folds together.
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1)
    hash = Math.imul(hash ^ key.charCodeAt(index), 0x01000193);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x45d9f3b);
  hash ^= hash >>> 16;
  return AVATAR_FILLS[(hash >>> 0) % AVATAR_FILLS.length]!;
}

export function initialsFor(name: string) {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return [...words[0]!].slice(0, 2).join("").toUpperCase();
  return `${[...words[0]!][0] ?? ""}${[...words.at(-1)!][0] ?? ""}`.toUpperCase();
}

/** Distinct people among these keys, in order, each under their main key. */
export function distinctPeople(pubkeys: ReadonlyArray<string>, people: People) {
  return [...new Set(pubkeys.map((key) => personKey(key, people)))];
}
