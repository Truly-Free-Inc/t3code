import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PingStateDocument,
  PingStateDocumentEntries,
  PingStateEntries,
  PingStateEvent,
  PingStateUpdate,
} from "@t3tools/contracts/pingState";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  type AtomCommandScheduler,
} from "./runtime.ts";

interface Entry {
  readonly id: string;
  readonly value: unknown;
  readonly updatedAt: number;
}
type Entries = Readonly<Record<string, Entry>>;
/** The documents a server sent, by name; one whose flag is off is absent. */
type Documents = Readonly<Partial<Record<PingStateDocument, Entries>>>;

const byId = (entries: ReadonlyArray<Entry>): Entries =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]));

/** One event folded in. A document that didn't change keeps its identity. */
export function applyPingStateEvent(state: Documents, event: PingStateEvent): Documents {
  const next: { [Doc in PingStateDocument]?: Entries } =
    event._tag === "snapshot" ? {} : { ...state };
  for (const { doc, entries } of event.docs) next[doc] = { ...next[doc], ...byId(entries) };
  return next;
}

/** A change made here that the subscription may not show yet. */
export interface PingStateLocalChange {
  /** Which update made it. */
  readonly update: number;
  readonly doc: PingStateDocument;
  readonly id: string;
  readonly value: unknown;
  /** The server's stamp once saved; null while the request runs. */
  readonly savedAt: number | null;
}

/** A document as this person should see it: their own changes at once, until the server is as new. */
export function withLocalChanges(
  doc: PingStateDocument,
  entries: Entries,
  changes: ReadonlyArray<PingStateLocalChange>,
): Entries {
  const shown = changes.filter(
    (change) =>
      change.doc === doc &&
      (change.savedAt === null || change.savedAt > (entries[change.id]?.updatedAt ?? -1)),
  );
  if (shown.length === 0) return entries;
  return {
    ...entries,
    ...byId(
      shown.map(({ id, value, savedAt }) => ({
        id,
        value,
        updatedAt: savedAt ?? entries[id]?.updatedAt ?? 0,
      })),
    ),
  };
}

/** The changes after `update` was saved; a newer change to the same entry stays as it is. */
export function saveLocalChanges(
  changes: ReadonlyArray<PingStateLocalChange>,
  update: number,
  saved: PingStateDocumentEntries,
): ReadonlyArray<PingStateLocalChange> {
  const stamps = byId(saved.entries);
  return changes.map((change) =>
    change.update === update
      ? { ...change, savedAt: stamps[change.id]?.updatedAt ?? change.savedAt }
      : change,
  );
}

/** Long enough for the subscription to have shown what an update saved. */
const LOCAL_CHANGE_TTL = "10 seconds";

/** Ping state per environment: each document live, and one command that changes them. */
export function createPingStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  scheduler: AtomCommandScheduler,
) {
  const documents = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:team-relay:ping-state",
    tag: WS_METHODS.teamRelayPingState,
    transform: (stream) => stream.pipe(Stream.scan((): Documents => ({}), applyPingStateEvent)),
  });
  const localChanges = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PingStateLocalChange>>([]).pipe(Atom.keepAlive),
  );
  const document = Atom.family((key: string) => {
    const [doc, environmentId] = JSON.parse(key) as [PingStateDocument, EnvironmentId];
    return Atom.make((get) => {
      const synced = Option.getOrUndefined(
        AsyncResult.value(get(documents({ environmentId, input: {} }))),
      )?.[doc];
      return synced ? withLocalChanges(doc, synced, get(localChanges(environmentId))) : null;
    });
  });
  const command = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:team-relay:ping-state-update",
    tag: WS_METHODS.teamRelayPingStateUpdate,
    scheduler,
    // In order, so the last change to an entry is the one that stays.
    concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
  });
  let updates = 0;

  return {
    /**
     * One Ping document's entries by id, or null until the server sent it. Read a value with
     * `pingStateValue`. Only for a document whose flag is on: reading one subscribes.
     */
    pingDocument: <Doc extends PingStateDocument>(
      environmentId: EnvironmentId,
      doc: Doc,
    ): Atom.Atom<PingStateEntries<Doc> | null> =>
      document(JSON.stringify([doc, environmentId])) as Atom.Atom<PingStateEntries<Doc> | null>,
    /** Changes one document. It shows at once and goes back if the server refuses it. */
    updatePingState: {
      ...command,
      run: (
        registry: AtomRegistry.AtomRegistry,
        target: { readonly environmentId: EnvironmentId; readonly input: PingStateUpdate },
      ) =>
        Effect.suspend(() => {
          const update = ++updates;
          const local = localChanges(target.environmentId);
          const { doc, changes } = target.input;
          const drop = Effect.sync(() =>
            registry.update(local, (all) => all.filter((change) => change.update !== update)),
          );
          const ids = new Set<string>(changes.map(({ id }) => id));
          registry.update(local, (all) => [
            ...all.filter((change) => change.doc !== doc || !ids.has(change.id)),
            ...changes.map(({ id, value }) => ({ update, doc, id, value, savedAt: null })),
          ]);
          return command.run(registry, target).pipe(
            Effect.tap((saved) =>
              Effect.sync(() =>
                registry.update(local, (all) => saveLocalChanges(all, update, saved)),
              ).pipe(Effect.andThen(drop.pipe(Effect.delay(LOCAL_CHANGE_TTL), Effect.forkDetach))),
            ),
            Effect.onError(() => drop),
          );
        }),
    },
  };
}
