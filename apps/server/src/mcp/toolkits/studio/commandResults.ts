import * as Predicate from "effect/Predicate";

/** Pure helpers for studio_run_command: batch references, result paths and result bounding. */

const REFERENCE = /^\$(\d+)((?:\.[^.]+)*)$/;
const MAX_KEYS_NAMED = 20;

const segmentsOf = (path: string) => path.split(".").filter((segment) => segment !== "");

/** The value at a dot path; numeric segments index arrays. Only own properties are walked. */
export const readPath = (
  value: unknown,
  path: string,
): { readonly found: boolean; readonly value: unknown } => {
  let current = value;
  for (const segment of segmentsOf(path)) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, segment)) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
};

export class UnresolvedReference {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/**
 * Replaces every string param `"$<index>.<path>"`, at any depth, with that value from the result of
 * an earlier item, keeping its type. Returns an UnresolvedReference naming the first that fails.
 */
export const resolveReferences = (
  value: unknown,
  earlier: ReadonlyArray<unknown>,
): unknown | UnresolvedReference => {
  if (typeof value === "string") {
    const match = REFERENCE.exec(value);
    if (match === null) return value;
    const index = Number(match[1]);
    if (index >= earlier.length) {
      return new UnresolvedReference(
        `"${value}" names item ${index}, which is not an earlier item (${earlier.length === 0 ? "none ran before this one" : `0-${earlier.length - 1} ran before this one`}).`,
      );
    }
    const path = match[2] ?? "";
    const read = readPath(earlier[index], path);
    return read.found && read.value !== undefined
      ? read.value
      : new UnresolvedReference(
          `"${value}" names nothing: item ${index}'s result has no ${path.slice(1)}.${describeKeys(earlier[index])}`,
        );
  }
  if (Array.isArray(value)) {
    const resolved: Array<unknown> = [];
    for (const entry of value) {
      const next = resolveReferences(entry, earlier);
      if (next instanceof UnresolvedReference) return next;
      resolved.push(next);
    }
    return resolved;
  }
  if (Predicate.isObject(value)) {
    const resolved: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const next = resolveReferences(entry, earlier);
      if (next instanceof UnresolvedReference) return next;
      resolved[key] = next;
    }
    return resolved;
  }
  return value;
};

/** " Its keys: a, b, c." for an object, so the next call can name a real path; else "". */
export const describeKeys = (value: unknown): string => {
  if (!Predicate.isObject(value) || Array.isArray(value)) return "";
  const keys = Object.keys(value);
  if (keys.length === 0) return "";
  const named = keys.slice(0, MAX_KEYS_NAMED).join(", ");
  return ` Its keys: ${named}${keys.length > MAX_KEYS_NAMED ? `, and ${keys.length - MAX_KEYS_NAMED} more` : ""}.`;
};

export const jsonText = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return JSON.stringify(String(value));
  }
};

/**
 * Fits a batch's results into `budget` characters of JSON: small results stay whole and the rest
 * share what is left equally, each cut to the start of its JSON text. Returns which were cut.
 */
export const fitResults = (
  values: ReadonlyArray<unknown>,
  budget: number,
  cut: (text: string, max: number) => string,
): { readonly results: ReadonlyArray<unknown>; readonly cut: ReadonlyArray<number> } => {
  const texts = values.map((value) => jsonText(value) ?? "null");
  // A cut result becomes a JSON string, which adds quotes, escapes and the array's comma.
  const overhead = (text: string) => JSON.stringify(text).length - text.length + 1;
  const order = texts.map((_, index) => index).sort((a, b) => texts[a]!.length - texts[b]!.length);
  const caps: Array<number> = [];
  let remaining = Math.max(0, budget - 2);
  let left = texts.length;
  for (const index of order) {
    const text = texts[index]!;
    const share = Math.floor(remaining / left);
    const whole = text.length + 1;
    const cap = whole <= share ? whole : Math.max(0, share - overhead(text.slice(0, share)));
    caps[index] = cap;
    remaining -= whole <= share ? whole : share;
    left -= 1;
  }
  const cutIndexes: Array<number> = [];
  const results = values.map((value, index) => {
    const text = texts[index]!;
    if (text.length + 1 <= caps[index]!) return value;
    cutIndexes.push(index);
    return cut(text, caps[index]!);
  });
  return { results, cut: cutIndexes };
};
