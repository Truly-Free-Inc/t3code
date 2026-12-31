import {
  toWireDraft,
  wireDraftId,
  type DraftVersion,
} from "@t3tools/client-runtime/state/ping-drafts";
import {
  pendingPhoneDrafts,
  phoneDraftImport,
  phoneDraftValue,
  phoneLaterImport,
} from "@t3tools/client-runtime/state/ping-mobile-messages";
import type { PingDraft } from "@t3tools/client-runtime/state/ping-sidebar";
import { isTeamRelayError } from "@t3tools/client-runtime/state/team-relay";
import {
  PingDraft as StoredDraft,
  type PingLaterItem,
  type PingStateEntries,
  type PingStateUpdate,
} from "@t3tools/contracts/pingState";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export { pendingPhoneDrafts, phoneDraftImport, phoneDraftValue, phoneLaterImport };

/** Maps a failed `updatePingState` draft save into the draft queue's outcome (`false` keeps it queued). */
export function classifyDraftSaveFailure(error: unknown): "conflict" | "too-large" | false {
  return isTeamRelayError(error) && (error.reason === "conflict" || error.reason === "too-large")
    ? error.reason
    : false;
}

export interface SkippedDraftConflict {
  readonly key: string;
  readonly id: string;
  readonly wire: StoredDraft;
}

function sameDraftContent(local: StoredDraft, remote: StoredDraft): boolean {
  if (local.text !== remote.text) return false;
  if (local.attachments.length !== remote.attachments.length) return false;
  return local.attachments.every(
    (attachment, index) => attachment.sha256 === remote.attachments[index]?.sha256,
  );
}

/**
 * Reconciles local `g:` drafts against the actual post-import `serverEntries` snapshot:
 * deletes only confirmed matches, surfacing differing/tombstoned/lost drafts as conflicts.
 */
export function reconcileLocalDraftsAfterImport(
  localDrafts: Iterable<readonly [string, PingDraft]>,
  serverEntries: PingStateEntries<"drafts">,
  now: number,
): {
  readonly confirmedKeys: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<SkippedDraftConflict>;
} {
  const confirmedKeys: string[] = [];
  const conflicts: SkippedDraftConflict[] = [];
  for (const [key, draft] of localDrafts) {
    if (!key.startsWith("g:")) continue;
    if (!draft.text && draft.attachments.length === 0) {
      confirmedKeys.push(key);
      continue;
    }
    const id = wireDraftId(key);
    const wire = toWireDraft(draft, now);
    const remote = serverEntries[id]?.value ?? null;
    if (remote !== null && sameDraftContent(wire, remote)) {
      confirmedKeys.push(key);
    } else {
      conflicts.push({ key, id, wire });
    }
  }
  return { confirmedKeys, conflicts };
}

/** Joins two phone drafts for one conversation into the "mine" side of a conflict. */
function joinHeldDrafts(held: StoredDraft, added: StoredDraft): StoredDraft {
  const repeated = held.text === added.text || held.text.endsWith(`\n\n${added.text}`);
  const mentions = [...new Set([...(held.mentions ?? []), ...(added.mentions ?? [])])];
  return {
    ...held,
    ...added,
    text: repeated ? held.text : [held.text, added.text].filter(Boolean).join("\n\n"),
    attachments: [
      ...held.attachments,
      ...added.attachments.filter(
        ({ sha256 }) => !held.attachments.some((attachment) => attachment.sha256 === sha256),
      ),
    ],
    ...(mentions.length > 0 ? { mentions } : {}),
  };
}

const HeldDrafts = Schema.fromJsonString(Schema.Record(Schema.String, StoredDraft));
const decodeHeldDrafts = Schema.decodeUnknownOption(HeldDrafts);
const encodeHeldDrafts = Schema.encodeUnknownOption(HeldDrafts);

/**
 * The phone drafts that disagree with the synced ones, kept on the phone until someone chooses.
 * An editor (its `DraftVersion`) only replaces what it put there itself. Anyone else's text joins.
 */
export function createHeldDraftStore(file: {
  readonly read: () => string | null;
  readonly write: (json: string) => Promise<unknown>;
}) {
  let drafts: Record<string, StoredDraft> | null = null;
  let writing: Promise<unknown> = Promise.resolve();
  const lastHeld = new WeakMap<DraftVersion, StoredDraft>();
  const listeners = new Set<() => void>();
  const load = (): Record<string, StoredDraft> =>
    (drafts ??= Option.getOrElse(decodeHeldDrafts(file.read()), () => ({})));
  const get = (key: string): StoredDraft | null => load()[key] ?? null;
  const set = (key: string, value: StoredDraft | null) => {
    const { [key]: _, ...rest } = load();
    drafts = value ? { ...rest, [key]: value } : rest;
    for (const listener of listeners) listener();
    const json = encodeHeldDrafts(drafts);
    if (Option.isSome(json)) {
      writing = writing.then(() => file.write(json.value)).catch(() => undefined);
    }
  };
  const isOwn = (held: StoredDraft, version: DraftVersion) => lastHeld.get(version) === held;
  return {
    get,
    isOwn,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Whether this editor ever put a draft here. */
    hasHeld: (version: DraftVersion): boolean => lastHeld.has(version),
    /** This editor continues from the kept draft, so it may replace it. */
    own: (held: StoredDraft, version: DraftVersion): void => {
      lastHeld.set(version, held);
    },
    clear: (key: string): void => set(key, null),
    /** Takes a sent message back out of the draft that joined it, and leaves the other text. */
    dropSent(
      key: string,
      sent: { readonly text: string; readonly attachmentShas: ReadonlySet<string> },
    ): void {
      const held = get(key);
      if (!held || !sent.text) return;
      const text = held.text.startsWith(`${sent.text}\n\n`)
        ? held.text.slice(sent.text.length + 2)
        : held.text.endsWith(`\n\n${sent.text}`)
          ? held.text.slice(0, -(sent.text.length + 2))
          : null;
      if (text === null) return;
      const attachments = held.attachments.filter(({ sha256 }) => !sent.attachmentShas.has(sha256));
      set(key, { ...held, text, attachments });
    },
    hold(key: string, value: StoredDraft | null, version?: DraftVersion): void {
      const held = get(key);
      const replaces = held === null || (version !== undefined && isOwn(held, version));
      if (version && value) lastHeld.set(version, value);
      if (replaces) {
        if (held !== value) set(key, value);
      } else if (value) set(key, joinHeldDrafts(held, value));
    },
  };
}

/** The draft a composer continues: the kept phone draft, then an unsaved edit, then the synced one. */
export function draftInComposer(
  held: StoredDraft | null,
  unsaved: { readonly value: StoredDraft | null } | undefined,
  synced: StoredDraft | null | undefined,
): StoredDraft | null {
  return held ?? (unsaved ? unsaved.value : (synced ?? null));
}

/**
 * Holds drafts typed specifically while `sync` is on and the first snapshot is still loading,
 * strictly separate from leftover phone drafts written in `activity.drafts` while sync was off (C1).
 */
export function createPreSnapshotDraftStore() {
  const map = new Map<string, PingDraft>();
  return {
    get: (place: string) => map.get(place),
    set: (place: string, draft: PingDraft) => {
      map.set(place, draft);
    },
    delete: (place: string) => {
      map.delete(place);
    },
  };
}

export const preSnapshotDraftStore = createPreSnapshotDraftStore();

/**
 * Reconciles pending phone-local `g:` drafts against the synced `drafts` document on every return
 * to sync using shared `pendingPhoneDrafts` + `phoneDraftImport` (C1). Never overwrites a synced
 * entry or tombstone, and deletes a local draft only if its reference is still unchanged.
 */
export async function reconcilePendingPhoneDrafts(input: {
  readonly drafts: {
    readonly entries: () => Iterable<[string, PingDraft]>;
    readonly get: (key: string) => PingDraft | undefined;
    readonly delete: (key: string) => unknown;
  };
  readonly entries: PingStateEntries<"drafts">;
  readonly now: number;
  readonly saveImport: (
    update: Extract<PingStateUpdate, { readonly doc: "drafts" }>,
  ) => Promise<PingStateEntries<"drafts"> | null>;
  readonly recordConflict: (id: string, wire: StoredDraft) => void;
}): Promise<"empty" | "reconciled" | "failed"> {
  const source = pendingPhoneDrafts(input.drafts.entries(), true);
  if (source.length === 0) return "empty";
  const { input: importUpdate } = phoneDraftImport(source, input.entries, input.now);
  let savedEntries: PingStateEntries<"drafts"> = {};
  if (importUpdate.changes.length > 0) {
    const saved = await input.saveImport(importUpdate);
    if (saved === null) return "failed";
    savedEntries = saved;
  }
  const serverEntries: PingStateEntries<"drafts"> = { ...input.entries, ...savedEntries };
  const { conflicts } = reconcileLocalDraftsAfterImport(source, serverEntries, input.now);
  for (const conflict of conflicts) {
    input.recordConflict(conflict.id, conflict.wire);
  }
  for (const [key, draft] of source) {
    if (input.drafts.get(key) === draft) input.drafts.delete(key);
  }
  return "reconciled";
}

/**
 * Module-scoped send/schedule lock and edit revision tracker keyed by `place` (`${scope}:${id}`),
 * surviving composer unmount/remount across tab switches (C2).
 */
export function createComposerSubmitStore() {
  const inFlight = new Set<string>();
  const revisions = new Map<string, number>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isSubmitting: (place: string): boolean => inFlight.has(place),
    revision: (place: string): number => revisions.get(place) ?? 0,
    noteEdit(place: string): number {
      const next = (revisions.get(place) ?? 0) + 1;
      revisions.set(place, next);
      return next;
    },
    beginSubmit(place: string): { readonly revision: number } | null {
      if (inFlight.has(place)) return null;
      inFlight.add(place);
      notify();
      return { revision: revisions.get(place) ?? 0 };
    },
    isCurrentRevision: (place: string, revision: number): boolean =>
      (revisions.get(place) ?? 0) === revision,
    endSubmit(place: string): void {
      if (!inFlight.delete(place)) return;
      notify();
    },
  };
}

export const composerSubmitStore = createComposerSubmitStore();

/**
 * Clears only the submitted portion of a draft after Send or Schedule succeeds:
 * preserves later typing/attachments (B4, C2) and hidden synced attachments when Files is off (B9).
 */
export function clearSubmittedDraft(
  current: PingDraft,
  submitted: {
    readonly text: string;
    readonly attachmentShas: ReadonlySet<string>;
    readonly clearAttachments: boolean;
    readonly revisionMatches?: boolean;
  },
): Partial<PingDraft> {
  const textUnchanged = (submitted.revisionMatches ?? true) && current.text === submitted.text;
  const remainingAttachments = submitted.clearAttachments
    ? current.attachments.filter((attachment) => !submitted.attachmentShas.has(attachment.sha256))
    : current.attachments;
  return {
    ...(textUnchanged ? { text: "", picked: [], alsoToChannel: false } : {}),
    attachments: remainingAttachments,
  };
}

export interface InAppPingAnnouncement {
  readonly key: string;
  readonly kind: "reminder" | "scheduled_failed";
  readonly text: string;
  readonly at: number;
}

/**
 * Selects newly due reminders (`notifiedBy === me`) and newly failed scheduled posts to announce
 * in-app. Always marks due items seen even while Do Not Disturb is on so nothing replays later (C5).
 */
export function collectNewDueAnnouncements(input: {
  readonly me: string;
  readonly subscribedAt: number;
  readonly doNotDisturb?: boolean;
  readonly later: PingStateEntries<"later"> | null;
  readonly scheduled: PingStateEntries<"scheduled"> | null;
  readonly seenReminders: Map<string, number>;
  readonly announcedScheduled: Set<string>;
}): ReadonlyArray<InAppPingAnnouncement> {
  const next: InAppPingAnnouncement[] = [];

  if (input.later) {
    for (const { id, value, updatedAt } of Object.values(input.later)) {
      if (
        !value ||
        value.state !== "in_progress" ||
        value.notifiedBy !== input.me ||
        value.remindAt === undefined ||
        updatedAt < input.subscribedAt ||
        value.conversationKey?.startsWith("c:") ||
        input.seenReminders.get(id) === value.remindAt
      ) {
        continue;
      }
      input.seenReminders.set(id, value.remindAt);
      if (input.doNotDisturb) continue;
      next.push({
        key: `later:${id}:${value.remindAt}`,
        kind: "reminder",
        text: value.text ?? "",
        at: value.remindAt,
      });
    }
  }

  if (input.scheduled) {
    for (const { id, value, updatedAt } of Object.values(input.scheduled)) {
      if (!value || value.state !== "failed" || value.hostKey !== input.me) continue;
      if (updatedAt < input.subscribedAt) continue;
      const key = `scheduled:${id}:${updatedAt}`;
      if (input.announcedScheduled.has(key)) continue;
      input.announcedScheduled.add(key);
      if (input.doNotDisturb) continue;
      next.push({
        key,
        kind: "scheduled_failed",
        text: value.error ?? "",
        at: updatedAt,
      });
    }
  }

  return next;
}

/** Due in-progress non-confidential reminders in `later` as of `now`, newest first. */
export function dueLaterReminders(
  entries: PingStateEntries<"later"> | null,
  now: number,
): ReadonlyArray<{ readonly id: string; readonly item: PingLaterItem }> {
  if (!entries) return [];
  return Object.values(entries)
    .flatMap(({ id, value }) =>
      value &&
      value.state === "in_progress" &&
      value.remindAt !== undefined &&
      value.remindAt <= now &&
      !value.conversationKey?.startsWith("c:")
        ? [{ id, item: value }]
        : [],
    )
    .sort((a, b) => (b.item.remindAt ?? 0) - (a.item.remindAt ?? 0));
}
