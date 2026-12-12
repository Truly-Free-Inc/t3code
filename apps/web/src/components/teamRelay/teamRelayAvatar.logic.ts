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

/**
 * Calm tints with initials in the same hue, at 7:1 or better in light and dark, so a missing
 * picture sits quietly beside real ones instead of shouting in a saturated block.
 */
export const AVATAR_FILLS = [
  "bg-blue-200 text-blue-900 dark:bg-blue-400/25 dark:text-blue-100",
  "bg-emerald-200 text-emerald-900 dark:bg-emerald-400/25 dark:text-emerald-100",
  "bg-orange-200 text-orange-900 dark:bg-orange-400/25 dark:text-orange-100",
  "bg-violet-200 text-violet-900 dark:bg-violet-400/25 dark:text-violet-100",
  "bg-pink-200 text-pink-900 dark:bg-pink-400/25 dark:text-pink-100",
  "bg-teal-200 text-teal-900 dark:bg-teal-400/25 dark:text-teal-100",
  "bg-amber-200 text-amber-900 dark:bg-amber-400/25 dark:text-amber-100",
  "bg-indigo-200 text-indigo-900 dark:bg-indigo-400/25 dark:text-indigo-100",
  "bg-lime-200 text-lime-900 dark:bg-lime-400/25 dark:text-lime-100",
  "bg-cyan-200 text-cyan-900 dark:bg-cyan-400/25 dark:text-cyan-100",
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
