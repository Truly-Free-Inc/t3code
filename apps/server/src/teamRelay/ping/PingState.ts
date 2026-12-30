/**
 * Ping state: a person's own Ping setup (sections, saved items, drafts…), kept on this server and
 * synced with their other computers through the relay. Each computer writes one encrypted event
 * per bucket for every key of its person, and merges what the others wrote to it.
 */
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  PING_STATE_DOCUMENT_FEATURE,
  PingStateDocumentEntries,
  type PingStateDocument,
  type PingStateEntries,
  type PingStateEvent,
  type PingStateUpdate,
} from "@t3tools/contracts/pingState";
import { TeamRelayError, TeamRelayIdentity } from "@t3tools/contracts/teamRelay";
import { TEAM_RELAY_CONVERSATION_CAPABILITIES } from "@t3tools/contracts/teamRelayCapabilities";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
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
  bucketEntries,
  bucketOf,
  decodeBucket,
  decodeDocument,
  encodeBucket,
  encodeDocument,
  newerEntries,
  PING_STATE_BUCKET_COUNT,
  PING_STATE_DOCUMENTS,
  pingDocumentOf,
  pingDTag,
  pingDTagsFor,
  sameValue,
  type PingDocument,
  type RawEntries,
  type RawEntry,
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
     * saved here first; the person's other computers get it a moment later.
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

const FLUSH_DELAY: Record<PingStateDocument, "1 second" | "3 seconds"> = {
  sidebar: "1 second",
  later: "1 second",
  // Typing changes a draft every few seconds, and the relay keeps every version.
  drafts: "3 seconds",
  scheduled: "1 second",
  threads: "1 second",
  notifications: "1 second",
  activity: "1 second",
};

const EMPTY: PingDocument = { entries: new Map(), buckets: new Map() };

interface DocumentChange {
  readonly connection: RelayConnection;
  readonly doc: PingStateDocument;
  readonly entries: RawEntries;
}

/** The person's documents for one relay connection, until its scope closes. */
const openStore = Effect.fn("PingState.open")(function* (
  person: TeamRelayChat.PersonSession,
  storageKey: string,
  changed: (change: DocumentChange) => Effect.Effect<unknown>,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const { connection, me, secretKey } = person;
  const prefix = `ping-state-${bytesToHex(sha256(new TextEncoder().encode(storageKey)))}`;
  const documents = new Map<PingStateDocument, PingDocument>();
  const documentOf = (doc: PingStateDocument) => documents.get(doc) ?? EMPTY;
  let keys: ReadonlyArray<string> = yield* person.keys;
  let supported = true;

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
    const document = decodeDocument(Buffer.from(saved.value).toString(), me);
    if (document) documents.set(doc, document);
  }

  /** Sends each bucket to the keys that don't have it yet. Runs outside the lock: it waits for OK. */
  const flush = Effect.fn("PingState.flush")(function* (doc: PingStateDocument) {
    const document = documentOf(doc);
    const buckets = new Set([...document.entries.keys()].map((id) => bucketOf(doc, id)));
    for (const bucket of buckets) {
      const sent = document.buckets.get(bucket);
      const missing = keys.filter((key) => !sent?.sentTo.has(key));
      if (missing.length === 0 || !supported) continue;
      const json = encodeBucket(bucketEntries(doc, bucket, document.entries));
      if (json === null) {
        yield* Effect.logWarning("Ping state is too big to sync", { doc, bucket });
        continue;
      }
      const at = Math.max(
        Math.floor((yield* Clock.currentTimeMillis) / 1000),
        (sent?.at ?? -1) + 1,
      );
      const delivered: string[] = [];
      for (const recipient of missing) {
        const event = signEvent(secretKey, {
          kind: KIND.appData,
          tags: [["d", pingDTag(doc, bucket, recipient)]],
          created_at: at,
          content: nip44Encrypt(json, conversationKey(recipient)),
        });
        const published = yield* connection.publish(event).pipe(
          Effect.as(true),
          Effect.catch((error) => {
            // An older relay takes no app data like this; the documents still work here.
            if (error.reason === "refused") supported = false;
            return Effect.succeed(false);
          }),
        );
        // Whatever is left goes out with the next change or connection.
        if (!published) break;
        delivered.push(recipient);
      }
      yield* Effect.suspend(() => {
        const now = documentOf(doc);
        const current = now.buckets.get(bucket);
        // A change made while sending still has to go to everyone.
        const sentTo =
          current === sent
            ? new Set([...(sent?.sentTo ?? []), ...delivered])
            : (current?.sentTo ?? new Set<string>());
        return save(doc, {
          entries: now.entries,
          buckets: new Map(now.buckets).set(bucket, { sentTo, at }),
        });
      }).pipe(lock.withPermits(1), Effect.ignore);
    }
  });

  const pending = new Map<PingStateDocument, Queue.Queue<void>>();
  for (const doc of PING_STATE_DOCUMENTS) {
    const queue = yield* Queue.sliding<void>(1);
    pending.set(doc, queue);
    yield* Stream.fromQueue(queue).pipe(
      Stream.debounce(FLUSH_DELAY[doc]),
      Stream.runForEach(() => flush(doc)),
      Effect.forkScoped,
    );
  }
  const flushSoon = (doc: PingStateDocument) => Queue.offer(pending.get(doc)!, undefined);
  const flushAll = Effect.forEach(PING_STATE_DOCUMENTS, flushSoon, { discard: true });

  /** A computer signed in or out: a new one gets everything this one has. */
  const refreshKeys = Effect.fn("PingState.refreshKeys")(function* () {
    keys = yield* person.keys;
    yield* flushAll;
  }, Effect.ignore);

  const merge = Effect.fn("PingState.merge")(
    function* (event: NostrEvent) {
      const doc = pingDocumentOf(tagValue(event, "d"), me);
      const json = doc && nip44Decrypt(event.content, conversationKey(event.pubkey));
      const incoming = json ? decodeBucket(json) : null;
      if (!doc || !incoming) return;
      const document = documentOf(doc);
      const newer = newerEntries(document.entries, incoming);
      if (newer.size === 0) return;
      const buckets = new Map(document.buckets);
      const held = new Set([...document.entries.keys()].map((id) => bucketOf(doc, id)));
      // The sender wrote to all of the person's keys, so there is nothing of ours to add yet.
      for (const bucket of new Set([...newer.keys()].map((id) => bucketOf(doc, id))))
        if (!held.has(bucket))
          buckets.set(bucket, { sentTo: new Set(keys), at: buckets.get(bucket)?.at ?? -1 });
      yield* save(doc, { entries: new Map([...document.entries, ...newer]), buckets });
      yield* changed({ connection, doc, entries: newer });
    },
    // Not point-free: `Effect.fn` would pass the event as ignore's options.
    (effect) => effect.pipe(lock.withPermits(1), Effect.ignore),
  );

  const isOurs = (event: NostrEvent) =>
    event.kind === KIND.appData && keys.includes(event.pubkey) && hasValidSignature(event);

  const receive = (event: NostrEvent) => {
    if (isOurs(event)) return merge(event);
    if (event.kind !== KIND.appData || keys.includes(event.pubkey)) return Effect.void;
    // Perhaps a computer that just signed in. Asking the relay can't happen on its reader.
    return refreshKeys().pipe(
      Effect.andThen(Effect.suspend(() => (isOurs(event) ? merge(event) : Effect.void))),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  };

  const receiveMembers = (event: NostrEvent) => {
    if (!event.tags.some(([name, key]) => name === "p" && key === me)) return Effect.void;
    const [, ...mine] = event.tags.find(
      ([name, ...listed]) => name === "keys" && listed.includes(me),
    ) ?? ["keys", me];
    return mine.length === keys.length && mine.every((key) => keys.includes(key))
      ? Effect.void
      : refreshKeys().pipe(Effect.forkIn(scope), Effect.asVoid);
  };

  // Apart, so a relay that refuses the app data filter still says when a computer signs in.
  const mine = { kinds: [KIND.appData], "#d": pingDTagsFor(me) };
  yield* connection.subscribe("ping-state", [{ ...mine, limit: 0 }], receive);
  yield* connection.subscribe(
    "ping-state-keys",
    [{ kinds: [KIND.groupMembers], limit: 0 }],
    receiveMembers,
  );
  const remote = yield* connection
    .query([{ ...mine, authors: keys, limit: keys.length * PING_STATE_BUCKET_COUNT }])
    .pipe(Effect.orElseSucceed((): ReadonlyArray<NostrEvent> => []));
  for (const event of remote) if (isOurs(event)) yield* merge(event);
  yield* flushAll;

  const update = Effect.fn("PingState.apply")(
    function* ({ doc, changes }: PingStateUpdate) {
      const now = yield* Clock.currentTimeMillis;
      const document = documentOf(doc);
      const staged = new Map<string, RawEntry>();
      for (const { id, value } of changes) {
        const held = staged.get(id) ?? document.entries.get(id);
        if (held && sameValue(held.value, value)) continue;
        staged.set(id, { value, updatedAt: Math.max(now, (held?.updatedAt ?? 0) + 1) });
      }
      if (staged.size > 0) {
        const entries = new Map([...document.entries, ...staged]);
        const buckets = new Map(document.buckets);
        for (const bucket of new Set([...staged.keys()].map((id) => bucketOf(doc, id)))) {
          if (encodeBucket(bucketEntries(doc, bucket, entries)) === null)
            return yield* refused(
              "There's no room for more here. Remove some items and try again.",
            );
          buckets.set(bucket, { sentTo: new Set(), at: buckets.get(bucket)?.at ?? -1 });
        }
        yield* save(doc, { entries, buckets });
        yield* changed({ connection, doc, entries: staged });
        yield* flushSoon(doc);
      }
      const stored = documentOf(doc).entries;
      return new Map(changes.map(({ id }) => [id, stored.get(id)!]));
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  return { connection, entries: (doc: PingStateDocument) => documentOf(doc).entries, update };
});

const make = Effect.gen(function* () {
  const relay = yield* TeamRelay.TeamRelay;
  const chat = yield* TeamRelayChat.TeamRelayChat;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const layerScope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const live = yield* PubSub.unbounded<DocumentChange>();
  let current: Effect.Success<ReturnType<typeof openStore>> | null = null;

  /** The documents on the person's open relay connection, reopened when that was replaced. */
  const store = Effect.gen(function* () {
    const person = yield* chat.personSession;
    if (current?.connection === person.connection) return current;
    current = null;
    const { url } = yield* relay.credentials;
    const { personId } = yield* relay.call("teamrelay.whoami", []).pipe(
      Effect.flatMap(decodeIdentity),
      Effect.mapError((error) =>
        error._tag === "TeamRelayError" ? error : failed("The relay didn't say who you are."),
      ),
    );
    const scope = yield* Scope.fork(layerScope);
    // By person, not key, so a new key for this server keeps what it saved.
    const opened = yield* openStore(person, `${url}|${personId}`, (change) =>
      PubSub.publish(live, change),
    ).pipe(
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    yield* person.connection.closed.pipe(
      Effect.andThen(Scope.close(scope, Exit.void)),
      Effect.forkIn(layerScope),
    );
    current = opened;
    return opened;
  }).pipe(lock.withPermits(1));

  const enabled = settings.getSettings.pipe(
    Effect.map(({ pingFeatures }) =>
      PING_STATE_DOCUMENTS.filter((doc) => pingFeatures[PING_STATE_DOCUMENT_FEATURE[doc]]),
    ),
    Effect.mapError(() => failed("Could not read this computer's settings.")),
  );
  const turnedOff = new TeamRelayError({
    reason: "disabled",
    detail: "Turn this Ping feature on in Settings → Labs first.",
  });
  const requireOn = Effect.fnUntraced(function* (doc: PingStateDocument) {
    if (!(yield* enabled).includes(doc)) return yield* turnedOff;
  });

  const read = Effect.fn("PingState.read")(function* <Doc extends PingStateDocument>(doc: Doc) {
    yield* requireOn(doc);
    const { entries } = typedEntries(doc, (yield* store).entries(doc));
    return Object.fromEntries(
      entries.map((entry) => [entry.id, entry]),
    ) as unknown as PingStateEntries<Doc>;
  });

  const update = Effect.fn("PingState.update")(function* (input: PingStateUpdate) {
    yield* requireOn(input.doc);
    if (
      input.doc === "drafts" &&
      TEAM_RELAY_CONVERSATION_CAPABILITIES.confidential_dm.drafts === "local_only" &&
      input.changes.some(({ id }) => id.startsWith("c:"))
    )
      return yield* refused(
        "Drafts in confidential messages stay on the device you wrote them on.",
      );
    return typedEntries(input.doc, yield* (yield* store).update(input));
  });

  const changes: PingState["Service"]["changes"] = Stream.unwrap(
    Effect.gen(function* () {
      const settingsChanges = yield* settings.subscribeChanges;
      let shown = yield* enabled;
      if (shown.length === 0) return yield* turnedOff;
      const opened = yield* store;
      // Before the snapshot, so nothing falls between the two.
      const updates = yield* PubSub.subscribe(live);
      const snapshot = (docs: ReadonlyArray<PingStateDocument>): PingStateEvent => ({
        _tag: "snapshot",
        docs: docs.map((doc) => typedEntries(doc, opened.entries(doc))),
      });
      const changed = Stream.fromSubscription(updates).pipe(
        Stream.filter(
          (change) => change.connection === opened.connection && shown.includes(change.doc),
        ),
        Stream.map(({ doc, entries }): PingStateEvent => ({
          _tag: "changed",
          docs: [typedEntries(doc, entries)],
        })),
      );
      const toggled = settingsChanges.pipe(
        Stream.mapEffect(() => enabled),
        Stream.filter((docs) => docs.join() !== shown.join()),
        Stream.map((docs) => {
          shown = docs;
          return snapshot(docs);
        }),
      );
      return Stream.sync(() => snapshot(shown)).pipe(
        Stream.concat(Stream.merge(changed, toggled)),
        // The client resubscribes, which opens a new connection.
        Stream.interruptWhen(opened.connection.closed),
        Stream.concat(
          Stream.fail(
            new TeamRelayError({
              reason: "unreachable",
              detail: "The relay connection closed.",
            }),
          ),
        ),
      );
    }),
  );

  return PingState.of({ read, update, changes });
});

export const layer = Layer.effect(PingState, make);
