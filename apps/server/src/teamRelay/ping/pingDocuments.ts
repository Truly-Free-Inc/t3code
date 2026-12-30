/**
 * Ping state documents, with no I/O: merging, buckets and the relay payload. Values stay raw JSON
 * here, so a computer on an older version never strips fields a newer one wrote.
 */
import { sha256 } from "@noble/hashes/sha2";
import { PING_STATE_DOCUMENT_FEATURE, type PingStateDocument } from "@t3tools/contracts/pingState";
import * as Schema from "effect/Schema";

export interface RawEntry {
  /** `null` once removed. */
  readonly value: unknown;
  readonly updatedAt: number;
}
export type RawEntries = ReadonlyMap<string, RawEntry>;

export const PING_STATE_DOCUMENTS = Object.keys(
  PING_STATE_DOCUMENT_FEATURE,
) as ReadonlyArray<PingStateDocument>;

/**
 * An encrypted payload holds 65535 bytes, so documents that grow are split by a hash of the
 * entry id. These counts are part of the wire format: every computer must agree on them.
 */
const BUCKETS: Record<PingStateDocument, number> = {
  sidebar: 1,
  later: 16,
  drafts: 16,
  scheduled: 16,
  threads: 16,
  notifications: 1,
  activity: 16,
};
export const PING_STATE_BUCKET_COUNT = Object.values(BUCKETS).reduce((sum, n) => sum + n, 0);

const encoder = new TextEncoder();

export const bucketOf = (doc: PingStateDocument, id: string) =>
  sha256(encoder.encode(id))[0]! % BUCKETS[doc];

export const bucketEntries = (doc: PingStateDocument, bucket: number, entries: RawEntries) =>
  [...entries].filter(([id]) => bucketOf(doc, id) === bucket);

const D_PREFIX = "thehub/ping/";

export const pingDTag = (doc: PingStateDocument, bucket: number, recipient: string) =>
  `${D_PREFIX}${doc}/${bucket}/${recipient}`;

/** Every `d` tag addressed to this key. */
export const pingDTagsFor = (recipient: string) =>
  PING_STATE_DOCUMENTS.flatMap((doc) =>
    Array.from({ length: BUCKETS[doc] }, (_, bucket) => pingDTag(doc, bucket, recipient)),
  );

/** The document a `d` tag names when it is addressed to `recipient`. */
export const pingDocumentOf = (dTag: string | undefined, recipient: string) => {
  const [doc, , to, ...rest] = dTag?.startsWith(D_PREFIX)
    ? dTag.slice(D_PREFIX.length).split("/")
    : [];
  return to === recipient && rest.length === 0
    ? PING_STATE_DOCUMENTS.find((known) => known === doc)
    : undefined;
};

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Newest wins; a tie goes to the greater JSON, so every computer picks the same one. */
const beats = (a: RawEntry, b: RawEntry) =>
  a.updatedAt === b.updatedAt
    ? JSON.stringify(a.value) > JSON.stringify(b.value)
    : a.updatedAt > b.updatedAt;

/** The entries of `incoming` that beat what `entries` holds. */
export const newerEntries = (
  entries: RawEntries,
  incoming: Iterable<readonly [string, RawEntry]>,
): RawEntries => {
  const newer = new Map<string, RawEntry>();
  for (const [id, entry] of incoming) {
    const held = newer.get(id) ?? entries.get(id);
    if (held === undefined || beats(entry, held)) newer.set(id, entry);
  }
  return newer;
};

const Row = Schema.Tuple([Schema.String, Schema.Number, Schema.Unknown]);
const Rows = Schema.Array(Row);

const toRow = ([id, entry]: readonly [string, RawEntry]) =>
  [id, entry.updatedAt, entry.value] as const;
const fromRow = ([id, updatedAt, value]: typeof Row.Type) => [id, { value, updatedAt }] as const;

const MAX_PAYLOAD_BYTES = 65_535;
const decodePayload = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ v: Schema.Literal(1), entries: Rows })),
);

/**
 * One bucket as JSON that fits an encrypted payload, leaving out the oldest removals when it must.
 * Null when the entries themselves don't fit.
 */
export const encodeBucket = (
  entries: ReadonlyArray<readonly [string, RawEntry]>,
): string | null => {
  const removed = ([, entry]: readonly [string, RawEntry]) => entry.value === null;
  const ordered = [
    ...entries.filter((item) => !removed(item)),
    ...entries.filter(removed).sort(([, a], [, b]) => b.updatedAt - a.updatedAt),
  ];
  let size = encoder.encode('{"v":1,"entries":[]}').length;
  const rows: string[] = [];
  for (const item of ordered) {
    const json = JSON.stringify(toRow(item));
    size += encoder.encode(json).length + 1;
    if (size > MAX_PAYLOAD_BYTES) {
      if (removed(item)) break;
      return null;
    }
    rows.push(json);
  }
  return `{"v":1,"entries":[${rows.join(",")}]}`;
};

export const decodeBucket = (json: string): ReadonlyArray<readonly [string, RawEntry]> | null => {
  const payload = decodePayload(json);
  return payload._tag === "Some" ? payload.value.entries.map(fromRow) : null;
};

/** What this computer last sent of one bucket. */
export interface SentBucket {
  /** Keys that have everything this computer changed in the bucket. */
  readonly sentTo: ReadonlySet<string>;
  /** `created_at` of the last event sent; the next must be greater to replace it. */
  readonly at: number;
}

export interface PingDocument {
  readonly entries: RawEntries;
  readonly buckets: ReadonlyMap<number, SentBucket>;
}

const StoredDocument = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    by: Schema.String,
    entries: Rows,
    buckets: Schema.Array(Schema.Tuple([Schema.Int, Schema.Array(Schema.String), Schema.Int])),
  }),
);
const decodeStored = Schema.decodeOption(StoredDocument);
const encodeStored = Schema.encodeSync(StoredDocument);

export const encodeDocument = (document: PingDocument, by: string) =>
  encodeStored({
    v: 1,
    by,
    entries: [...document.entries].map(toRow),
    buckets: [...document.buckets].map(([bucket, sent]) => [bucket, [...sent.sentTo], sent.at]),
  });

/** A saved document. What another key of this server sent says nothing about this one. */
export const decodeDocument = (json: string, by: string): PingDocument | null => {
  const stored = decodeStored(json);
  if (stored._tag === "None") return null;
  return {
    entries: new Map(stored.value.entries.map(fromRow)),
    buckets: new Map(
      stored.value.by === by
        ? stored.value.buckets.map(([bucket, sentTo, at]) => [
            bucket,
            { sentTo: new Set(sentTo), at },
          ])
        : [],
    ),
  };
};
