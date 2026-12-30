/**
 * Ping state: a person's own Ping setup (sections, saved items, drafts…), kept on this server and
 * synced with their other computers through the relay. Each computer writes one encrypted event
 * per bucket for every key of its person, and merges what the others wrote to it.
 */
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  isPingStateDocumentOn,
  PingStateDocumentEntries,
  type PingStateDocument,
  type PingStateEntries,
  type PingStateEvent,
  type PingStateUpdate,
  type PingSyncStatus,
} from "@t3tools/contracts/pingState";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { TeamRelayError, TeamRelayIdentity } from "@t3tools/contracts/teamRelay";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  hasValidSignature,
  KIND,
  nip44ConversationKey,
  nip44Decrypt,
  nip44Encrypt,
  signEvent,
  tagValue,
  type NostrEvent,
} from "../nostr.ts";
import type { RelayConnection } from "../relayConnection.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import {
  decodeBucket,
  decodeDocument,
  digestOf,
  encodeBucket,
  encodeDocument,
  entriesOf,
  entryOf,
  isSyncable,
  newerEntries,
  parsePingDTag,
  PING_STATE_DOCUMENTS,
  pingDTag,
  pingDTagsFor,
  sameValue,
  withEntries,
  withSent,
  type PingDocument,
  type RawEntries,
  type RawEntry,
  type SentBucket,
} from "./pingDocuments.ts";

export class PingState extends Context.Service<
  PingState,
  {
    /** One document's entries by id, removed ones included. Fails while its flag is off. */
    readonly read: <Doc extends PingStateDocument>(
      doc: Doc,
    ) => Effect.Effect<PingStateEntries<Doc>, TeamRelayError>;
    /**
     * Changes a document whose flag is on and answers with the entries as stored. The change is
     * saved here first; the person's other computers get it a moment later. All of it applies or
     * none: `conflict` when an `expectedUpdatedAt` differs, `too-large` when there is no room.
     */
    readonly update: (
      input: PingStateUpdate,
    ) => Effect.Effect<PingStateDocumentEntries, TeamRelayError>;
    /**
     * Every document whose flag is on, then changes from this and the person's other computers.
     * Fails when the relay connection closes; subscribe again to reconnect.
     */
    readonly changes: Stream.Stream<PingStateEvent, TeamRelayError>;
  }
>()("t3/teamRelay/ping/PingState") {}

const decodeIdentity = Schema.decodeUnknownEffect(TeamRelayIdentity);
const decodeEntries = Schema.decodeUnknownOption(PingStateDocumentEntries);

const failed = (detail: string) => new TeamRelayError({ reason: "failed", detail });
const refused = (detail: string) => new TeamRelayError({ reason: "refused", detail });

/** Entries as clients read them. One a newer version wrote in a shape unknown here is left out. */
const typedEntries = (
  doc: PingStateDocument,
  entries: Iterable<readonly [string, RawEntry]>,
): PingStateDocumentEntries => {
  const all = [...entries].map(([id, entry]) => ({ id, ...entry }));
  const whole = decodeEntries({ doc, entries: all });
  if (whole._tag === "Some") return whole.value;
  return {
    doc,
    entries: all.flatMap((entry): ReadonlyArray<unknown> => {
      const one = decodeEntries({ doc, entries: [entry] });
      return one._tag === "Some" ? one.value.entries : [];
    }),
  } as unknown as PingStateDocumentEntries;
};

/** Edits wait this long for the next one, because the relay keeps every version. */
const FLUSH_DELAY_MS: Record<PingStateDocument, number> = {
  sidebar: 1_000,
  later: 1_000,
  drafts: 3_000,
  scheduled: 1_000,
  threads: 1_000,
  notifications: 1_000,
  activity: 1_000,
};
/** Someone who never stops typing still gets their draft to their other computers. */
const FLUSH_MAX_WAIT_MS = 10_000;

const RETRY_CAP_MS = 60_000;
const retryDelay = (failures: number) => Math.min(1_000 * 2 ** failures, RETRY_CAP_MS);

/** The relay's own limit on filters in one request. */
const FILTERS_PER_REQUEST = 10;

const REOPEN_SCHEDULE = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.millis(RETRY_CAP_MS))),
  ),
  // Whoever opens Ping next sends what is still left.
  Schedule.upTo({ duration: Duration.hours(1) }),
);

const EMPTY: PingDocument = new Map();

/** The relay's words for a kind it doesn't take; an older one asks app data for a channel. */
const isUnsupported = (error: TeamRelayError) =>
  error.reason === "refused" &&
  /^kind \d+ is not accepted|need an h tag naming the channel/.test(error.detail);

type Changed = Exclude<PingStateEvent, { readonly _tag: "snapshot" }>;
interface StoreChange {
  readonly connection: RelayConnection;
  readonly event: Changed;
}

/** The person's documents for one relay connection, until its scope closes. */
const openStore = Effect.fn("PingState.open")(function* (options: {
  readonly person: TeamRelayChat.PersonSession;
  readonly storageKey: string;
  /** Asked again wherever a document is about to be sent or taken in. */
  readonly isOn: (doc: PingStateDocument) => Effect.Effect<boolean>;
  readonly publishChange: (event: Changed) => Effect.Effect<unknown>;
}) {
  const { person, isOn, publishChange } = options;
  const { connection, me, secretKey } = person;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const prefix = `ping-state-${bytesToHex(sha256(new TextEncoder().encode(options.storageKey)))}`;
  const documents = new Map<PingStateDocument, PingDocument>();
  const documentOf = (doc: PingStateDocument) => documents.get(doc) ?? EMPTY;
  let on: ReadonlyArray<PingStateDocument> = [];
  let keys: ReadonlyArray<string> = [me];
  let sync: PingSyncStatus = "syncing";

  const conversationKeys = new Map<string, Uint8Array>();
  const conversationKey = (pubkey: string) => {
    const known = conversationKeys.get(pubkey) ?? nip44ConversationKey(secretKey, pubkey);
    conversationKeys.set(pubkey, known);
    return known;
  };

  const save = Effect.fnUntraced(function* (doc: PingStateDocument, next: PingDocument) {
    yield* secrets.set(`${prefix}-${doc}`, Buffer.from(encodeDocument(next, me))).pipe(
      Effect.tapError((cause) => Effect.logWarning("Ping state write failed", cause)),
      Effect.mapError(() => failed("Could not save your Ping settings on this computer.")),
    );
    documents.set(doc, next);
  });

  for (const doc of PING_STATE_DOCUMENTS) {
    const saved = yield* secrets.get(`${prefix}-${doc}`).pipe(
      Effect.tapError((cause) => Effect.logWarning("Ping state load failed", cause)),
      Effect.mapError(() => failed("Could not load your Ping settings on this computer.")),
    );
    if (saved._tag === "None") continue;
    const now = yield* Clock.currentTimeMillis;
    const document = decodeDocument(doc, Buffer.from(saved.value).toString(), me, now);
    if (document) documents.set(doc, document);
  }

  /**
   * Buckets to send, each with a token its last edit made. What other computers sent is not here:
   * they sent it to every key themselves, and passing it on would multiply every change.
   */
  const unsent = new Map<PingStateDocument, Map<number, object>>();
  const markUnsent = (doc: PingStateDocument, buckets: Iterable<number>) => {
    const marked = unsent.get(doc) ?? new Map<number, object>();
    for (const bucket of buckets) marked.set(bucket, {});
    unsent.set(doc, marked);
  };

  const publishBucket = Effect.fnUntraced(function* (
    doc: PingStateDocument,
    bucket: number,
    recipient: string,
    json: string,
  ) {
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const at = Math.max(now, (documentOf(doc).get(bucket)?.sent.get(recipient)?.at ?? -1) + 1);
    const event = signEvent(secretKey, {
      kind: KIND.appData,
      tags: [["d", pingDTag(doc, bucket, recipient)]],
      created_at: at,
      content: nip44Encrypt(json, conversationKey(recipient)),
    });
    yield* connection.publish(event);
    return at;
  });

  /**
   * Sends a document's unsent buckets to the keys that don't have them. False when the relay
   * didn't take one for now. Waits for OK, so it never runs under the lock.
   */
  const flush = Effect.fn("PingState.flush")(function* (doc: PingStateDocument) {
    for (const [bucket, edit] of unsent.get(doc) ?? []) {
      const encoded = encodeBucket(documentOf(doc).get(bucket)?.entries ?? new Map());
      const digest = digestOf(encoded);
      if (encoded.tooLarge) {
        // It waits here until this or another computer makes room.
        yield* Effect.logWarning("Ping state is too big to sync", {
          doc,
          bucket,
          bytes: encoded.size,
        });
        continue;
      }
      const sent = new Map<string, SentBucket>();
      let failure: TeamRelayError | null = null;
      for (const recipient of keys) {
        if (documentOf(doc).get(bucket)?.sent.get(recipient)?.digest === digest) continue;
        if (sync === "unsupported" || !(yield* isOn(doc))) return true;
        const published = yield* Effect.result(publishBucket(doc, bucket, recipient, encoded.json));
        if (published._tag === "Failure") {
          failure = published.failure;
          break;
        }
        sent.set(recipient, { at: published.success, digest });
      }
      if (sent.size > 0)
        yield* Effect.suspend(() => save(doc, withSent(documentOf(doc), bucket, sent))).pipe(
          lock.withPermits(1),
          Effect.ignore,
        );
      if (failure && isUnsupported(failure)) {
        // The documents still work on this computer.
        sync = "unsupported";
        yield* publishChange({ _tag: "sync", sync });
        return true;
      }
      if (failure) return false;
      if (unsent.get(doc)?.get(bucket) === edit) unsent.get(doc)?.delete(bucket);
    }
    return true;
  });

  /** What waits for the relay, one at a time. One that failed goes again, later each time. */
  const work = yield* Queue.unbounded<Effect.Effect<boolean>>();
  let failures = 0;
  yield* Queue.take(work).pipe(
    Effect.flatMap((task) =>
      task.pipe(
        Effect.flatMap((done) => {
          if (done) {
            failures = 0;
            return Effect.void;
          }
          return Effect.sleep(retryDelay(failures++)).pipe(
            Effect.andThen(Queue.offer(work, task)),
            Effect.asVoid,
          );
        }),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  const timers = yield* FiberMap.make<PingStateDocument>();
  const editedAt = new Map<PingStateDocument, number>();
  const flushSoon = Effect.fnUntraced(function* (doc: PingStateDocument) {
    const now = yield* Clock.currentTimeMillis;
    const since = editedAt.get(doc) ?? now;
    editedAt.set(doc, since);
    const wait = Math.max(0, Math.min(FLUSH_DELAY_MS[doc], since + FLUSH_MAX_WAIT_MS - now));
    yield* FiberMap.run(
      timers,
      doc,
      Effect.sleep(wait).pipe(
        Effect.andThen(Effect.sync(() => editedAt.delete(doc))),
        Effect.andThen(Queue.offer(work, flush(doc))),
      ),
    );
  });

  /** Queues every bucket that differs from what this computer last sent some key. */
  const flushDifferences = Effect.fnUntraced(function* (docs: ReadonlyArray<PingStateDocument>) {
    for (const doc of docs) {
      const behind = [...documentOf(doc)].flatMap(([bucket, { entries, sent }]) => {
        if (entries.size === 0) return [];
        const digest = digestOf(encodeBucket(entries));
        return keys.every((key) => sent.get(key)?.digest === digest) ? [] : [bucket];
      });
      if (behind.length === 0) continue;
      markUnsent(doc, behind);
      yield* Queue.offer(work, flush(doc));
    }
  });

  const isMine = (event: NostrEvent) =>
    event.kind === KIND.appData && keys.includes(event.pubkey) && hasValidSignature(event);

  /** Takes in one event a key of this person wrote. */
  const merge = Effect.fn("PingState.merge")(
    function* (event: NostrEvent) {
      const address = parsePingDTag(tagValue(event, "d"));
      if (!address || !(yield* isOn(address.doc))) return;
      const { doc, bucket, recipient } = address;
      let document = documentOf(doc);
      let taken: RawEntries = new Map();
      if (event.pubkey === me) {
        const known = document.get(bucket)?.sent.get(recipient)?.at ?? -1;
        // Sent by this computer but forgotten: the next one has to be newer still.
        if (event.created_at > known)
          document = withSent(document, bucket, [
            [recipient, { at: event.created_at, digest: null }],
          ]);
      }
      if (recipient === me) {
        const json = nip44Decrypt(event.content, conversationKey(event.pubkey));
        const incoming = json === null ? null : decodeBucket(json);
        const now = yield* Clock.currentTimeMillis;
        taken = incoming ? newerEntries(doc, document, incoming, now) : taken;
        if (taken.size > 0) document = withEntries(doc, document, taken, now).document;
      }
      if (taken.size === 0) {
        // What this computer sent, which the relay can tell again: no need to write it down.
        documents.set(doc, document);
        return;
      }
      yield* save(doc, document);
      yield* publishChange({ _tag: "changed", docs: [typedEntries(doc, taken)] });
      // Only for a change of this computer's own that waits, perhaps for the room this made.
      if (unsent.get(doc)?.has(bucket) && !editedAt.has(doc)) yield* flushSoon(doc);
    },
    // Not point-free: `Effect.fn` would pass the event as ignore's options.
    (effect) => effect.pipe(lock.withPermits(1), Effect.ignore),
  );

  /**
   * Reads what this person's computers wrote and sends what they lack. With `newKeysOnly` it stops
   * when no computer signed in or out. False when the relay couldn't be asked.
   */
  const pull = Effect.fn("PingState.pull")(
    function* (docs: ReadonlyArray<PingStateDocument>, newKeysOnly: boolean) {
      const wanted = docs.filter((doc) => on.includes(doc));
      if (wanted.length === 0) return true;
      const current = yield* person.keys;
      const same = current.length === keys.length && current.every((key) => keys.includes(key));
      if (newKeysOnly && same) return true;
      const toMe = pingDTagsFor(wanted, me);
      const filters = [
        { authors: current, "#d": toMe, limit: current.length * toMe.length },
        ...current
          .filter((key) => key !== me)
          .map((key) => ({ authors: [me], "#d": pingDTagsFor(wanted, key), limit: toMe.length })),
      ].map((filter) => ({ kinds: [KIND.appData], ...filter }));
      const events: NostrEvent[] = [];
      for (let start = 0; start < filters.length; start += FILTERS_PER_REQUEST)
        events.push(
          ...(yield* connection.query(filters.slice(start, start + FILTERS_PER_REQUEST))),
        );
      keys = current;
      for (const event of events) if (isMine(event)) yield* merge(event);
      yield* flushDifferences(wanted);
      return true;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
  );
  const checkKeys = Effect.suspend(() => Queue.offer(work, pull(on, true))).pipe(Effect.asVoid);

  const receive = (event: NostrEvent) => {
    if (isMine(event)) return merge(event);
    // Perhaps a computer that just signed in. Asking the relay can't happen on its reader.
    return event.kind === KIND.appData && !keys.includes(event.pubkey) ? checkKeys : Effect.void;
  };

  const receiveMembers = (event: NostrEvent) => {
    if (!event.tags.some(([name, key]) => name === "p" && key === me)) return Effect.void;
    const [, ...listed] = event.tags.find(
      ([name, ...all]) => name === "keys" && all.includes(me),
    ) ?? ["keys", me];
    return listed.length === keys.length && listed.every((key) => keys.includes(key))
      ? Effect.void
      : checkKeys;
  };
  // Apart, so a relay that refuses the app data filter still says when a computer signs in.
  yield* connection.subscribe(
    "ping-state-keys",
    [{ kinds: [KIND.groupMembers], limit: 0 }],
    receiveMembers,
  );

  /** Listens for exactly these documents; the caller pulls the ones it returns, which are new. */
  const listenTo = Effect.fnUntraced(function* (docs: ReadonlyArray<PingStateDocument>) {
    const added = docs.filter((doc) => !on.includes(doc));
    const removed = on.filter((doc) => !docs.includes(doc));
    on = docs;
    for (const doc of removed) {
      yield* FiberMap.remove(timers, doc);
      editedAt.delete(doc);
      unsent.delete(doc);
    }
    if (added.length > 0 || removed.length > 0)
      yield* connection
        .subscribe(
          "ping-state",
          [{ kinds: [KIND.appData], "#d": pingDTagsFor(docs, me), limit: 0 }],
          receive,
        )
        .pipe(Scope.provide(scope));
    return added;
  });

  const update = Effect.fn("PingState.apply")(
    function* ({ doc, changes }: PingStateUpdate) {
      const now = yield* Clock.currentTimeMillis;
      const document = documentOf(doc);
      const isStale = changes.some(({ id, expectedUpdatedAt: expected }) => {
        if (expected === undefined) return false;
        const held = entryOf(doc, document, id);
        return expected === null ? !!held && held.value !== null : held?.updatedAt !== expected;
      });
      if (isStale)
        return yield* new TeamRelayError({
          reason: "conflict",
          detail: "This changed on another device. Look at it again and retry.",
        });
      const staged = new Map<string, RawEntry>();
      for (const { id, value } of changes) {
        const held = staged.get(id) ?? entryOf(doc, document, id);
        if (held && sameValue(held.value, value)) continue;
        staged.set(id, { value, updatedAt: Math.max(now, (held?.updatedAt ?? 0) + 1) });
      }
      if (staged.size > 0) {
        const { document: next, buckets } = withEntries(doc, document, staged, now);
        for (const bucket of buckets) {
          const after = encodeBucket(next.get(bucket)!.entries);
          if (!after.tooLarge) continue;
          // Other computers' changes can fill a bucket past its limit; making room must work.
          if (after.size > encodeBucket(document.get(bucket)?.entries ?? new Map()).size)
            return yield* new TeamRelayError({
              reason: "too-large",
              detail: "There's no room for more here. Remove some items and try again.",
            });
        }
        yield* save(doc, next);
        yield* publishChange({ _tag: "changed", docs: [typedEntries(doc, staged)] });
        markUnsent(doc, buckets);
        yield* flushSoon(doc);
      }
      const stored = documentOf(doc);
      return new Map(changes.map(({ id }) => [id, entryOf(doc, stored, id)!]));
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  return {
    connection,
    entries: (doc: PingStateDocument) => entriesOf(documentOf(doc)),
    sync: () => sync,
    /** Whether something still has to reach the person's other computers. */
    hasUnsent: () => sync === "syncing" && [...unsent.values()].some((marked) => marked.size > 0),
    update,
    /** Starts with these documents: what other computers wrote is in when this ends. */
    start: Effect.fnUntraced(function* (docs: ReadonlyArray<PingStateDocument>) {
      yield* listenTo(docs);
      if (!(yield* pull(docs, false))) yield* Queue.offer(work, pull(docs, false));
    }),
    /** Follows a flag: one turned off stops syncing at once, one turned on catches up. */
    setDocuments: Effect.fnUntraced(function* (docs: ReadonlyArray<PingStateDocument>) {
      const added = yield* listenTo(docs);
      if (added.length > 0) yield* Queue.offer(work, pull(added, false));
      // One turned off and on at once may have stopped halfway.
      for (const doc of docs)
        if (unsent.get(doc)?.size && !editedAt.has(doc)) yield* Queue.offer(work, flush(doc));
    }),
  };
});

const make = Effect.gen(function* () {
  const relay = yield* TeamRelay.TeamRelay;
  const chat = yield* TeamRelayChat.TeamRelayChat;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const layerScope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const live = yield* PubSub.unbounded<StoreChange>();
  type Store = Effect.Success<ReturnType<typeof openStore>>;
  let current: { readonly store: Store; readonly scope: Scope.Closeable } | null = null;

  const documentsOn = ({ pingFeatures }: ServerSettingsValue) =>
    PING_STATE_DOCUMENTS.filter((doc) => isPingStateDocumentOn(pingFeatures, doc));
  const enabled = settings.getSettings.pipe(
    Effect.map(documentsOn),
    Effect.mapError(() => failed("Could not read this computer's settings.")),
  );
  const isOn = (doc: PingStateDocument) =>
    enabled.pipe(
      Effect.map((docs) => docs.includes(doc)),
      Effect.orElseSucceed(() => false),
    );
  const turnedOff = new TeamRelayError({
    reason: "disabled",
    detail: "Turn this Ping feature on in Settings → Labs first.",
  });
  const requireOn = Effect.fnUntraced(function* (doc: PingStateDocument) {
    if (!(yield* isOn(doc))) return yield* turnedOff;
  });

  const close = Effect.suspend(() => {
    const closing = current;
    current = null;
    return closing ? Scope.close(closing.scope, Exit.void) : Effect.void;
  });

  /** The documents on the person's open relay connection, reopened when that was replaced. */
  const openStoreNow: Effect.Effect<Store, TeamRelayError> = Effect.gen(function* () {
    const person = yield* chat.personSession;
    if (current?.store.connection === person.connection) return current.store;
    yield* close;
    const { url } = yield* relay.credentials;
    const { personId } = yield* relay.call("teamrelay.whoami", []).pipe(
      Effect.flatMap(decodeIdentity),
      Effect.mapError((error) =>
        error._tag === "TeamRelayError" ? error : failed("The relay didn't say who you are."),
      ),
    );
    const scope = yield* Scope.fork(layerScope);
    return yield* Effect.gen(function* () {
      const settingsChanges = yield* settings.subscribeChanges;
      const docs = yield* enabled;
      if (docs.length === 0) return yield* turnedOff;
      const store = yield* openStore({
        person,
        // By person, not key, so a new key for this server keeps what it saved.
        storageKey: `${url}|${personId}`,
        isOn,
        publishChange: (event) => PubSub.publish(live, { connection: person.connection, event }),
      });
      yield* store.start(docs);
      current = { store, scope };
      yield* settingsChanges.pipe(
        // In the layer's scope: with every flag off this closes the scope it would run in.
        Stream.runForEach(() => followFlags(store).pipe(Effect.forkIn(layerScope))),
        Effect.forkIn(scope),
      );
      yield* person.connection.closed.pipe(
        Effect.andThen(whenClosed(store)),
        Effect.forkIn(layerScope),
      );
      return store;
    }).pipe(
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
  }).pipe(lock.withPermits(1));

  const followFlags = Effect.fnUntraced(
    function* (store: Store) {
      if (current?.store !== store) return;
      const docs = yield* enabled;
      yield* docs.length === 0 ? close : store.setDocuments(docs);
    },
    (effect) => effect.pipe(lock.withPermits(1), Effect.ignore),
  );

  const whenClosed = Effect.fnUntraced(function* (store: Store) {
    yield* Effect.suspend(() => (current?.store === store ? close : Effect.void)).pipe(
      lock.withPermits(1),
    );
    // Nobody may be looking any more, and what they changed still has to reach their computers.
    if (store.hasUnsent())
      yield* openStoreNow.pipe(
        Effect.retry({
          schedule: REOPEN_SCHEDULE,
          while: (error) => error.reason === "unreachable",
        }),
        Effect.ignore,
      );
  });

  const read = Effect.fn("PingState.read")(function* <Doc extends PingStateDocument>(doc: Doc) {
    yield* requireOn(doc);
    const { entries } = typedEntries(doc, (yield* openStoreNow).entries(doc));
    return Object.fromEntries(
      entries.map((entry) => [entry.id, entry]),
    ) as unknown as PingStateEntries<Doc>;
  });

  const update = Effect.fn("PingState.update")(function* (input: PingStateUpdate) {
    yield* requireOn(input.doc);
    if (input.changes.some(({ id }) => !isSyncable(input.doc, id)))
      return yield* refused(
        "Drafts in confidential messages stay on the device you wrote them on.",
      );
    return typedEntries(input.doc, yield* (yield* openStoreNow).update(input));
  });

  /** These documents' snapshot and changes, until the relay connection closes. */
  const follow = (docs: ReadonlyArray<PingStateDocument>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const store = yield* openStoreNow;
        // Before the snapshot, so nothing falls between the two.
        const updates = yield* PubSub.subscribe(live);
        const snapshot = Stream.sync((): PingStateEvent => ({
          _tag: "snapshot",
          sync: store.sync(),
          docs: docs.map((doc) => typedEntries(doc, store.entries(doc))),
        }));
        const changed = Stream.fromSubscription(updates).pipe(
          Stream.filter(({ connection }) => connection === store.connection),
          Stream.map(({ event }): PingStateEvent => event),
          Stream.filterEffect((event) =>
            event._tag === "changed" && event.docs[0]
              ? isOn(event.docs[0].doc)
              : Effect.succeed(true),
          ),
        );
        return snapshot.pipe(
          Stream.concat(changed),
          Stream.interruptWhen(store.connection.closed),
          // The client subscribes again, which opens a new connection.
          Stream.concat(
            Stream.fail(
              new TeamRelayError({ reason: "unreachable", detail: "The relay connection closed." }),
            ),
          ),
        );
      }),
    );

  const changes: PingState["Service"]["changes"] = Stream.unwrap(
    Effect.gen(function* () {
      const settingsChanges = yield* settings.subscribeChanges;
      const first = yield* enabled;
      if (first.length === 0) return yield* turnedOff;
      return Stream.concat(
        Stream.succeed(first),
        settingsChanges.pipe(Stream.map(documentsOn)),
      ).pipe(
        Stream.changesWith((a, b) => a.join() === b.join()),
        Stream.switchMap((docs) =>
          docs.length === 0
            ? Stream.succeed<PingStateEvent>({ _tag: "snapshot", sync: "syncing", docs: [] })
            : follow(docs),
        ),
      );
    }),
  );

  return PingState.of({ read, update, changes });
});

export const layer = Layer.effect(PingState, make);
