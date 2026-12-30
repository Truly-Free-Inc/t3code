/**
 * Ping files, links and channel bookmarks service (flag `files`).
 *
 * Enforces `pingFeatures.files` and `TEAM_RELAY_CONVERSATION_CAPABILITIES` on the server:
 * confidential DMs and shared T3 threads are refused for files, bookmarks and sharing.
 */
import {
  classifyPingFile,
  extractPingLinks,
  parseSafeHttpUrl,
  type PingBookmarkAction,
  type PingBookmarkActionResult,
  type PingBookmarksListInput,
  type PingBookmarksListResult,
  type PingFileDownloadUrlInput,
  type PingFileDownloadUrlResult,
  type PingFileEntry,
  type PingFileShareInput,
  type PingFileShareResult,
  type PingFilesListInput,
  type PingFilesListResult,
  type PingFileUploadUrlInput,
  type PingFileUploadUrlResult,
  type PingLinkEntry,
  type PingLinksListInput,
  type PingLinksListResult,
  PING_FILES_MAX_UPLOAD_BYTES,
} from "@t3tools/contracts/pingFiles";
import {
  TEAM_RELAY_CONVERSATION_CAPABILITIES,
  teamRelayConversationClass,
} from "@t3tools/contracts/teamRelayCapabilities";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import type { TeamRelayAttachment, TeamRelayChatChannel } from "@t3tools/contracts/teamRelayChat";
import { bytesToHex, randomBytes } from "@noble/hashes/utils";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";

import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { KIND, signEvent, tagValue, tagValues, type NostrEvent } from "../nostr.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import { cleanupLeftoverPingTempFiles, streamCopyBlossomBlob } from "./PingFilesBlossom.ts";
import {
  BOOKMARK_STATE_TOPIC,
  BOOKMARK_TOPIC,
  bookmarkDraft,
  bookmarkFolderDraft,
  bookmarkRemoveDraft,
  isBookmarkEvent,
  projectBookmarks,
} from "./PingFilesBookmarks.ts";
import { issuePingDownloadUrl, issuePingUploadUrl } from "./PingFilesHttp.ts";

export class PingFiles extends Context.Service<
  PingFiles,
  {
    readonly listFiles: (
      input: PingFilesListInput,
    ) => Effect.Effect<PingFilesListResult, TeamRelayError>;
    readonly listLinks: (
      input: PingLinksListInput,
    ) => Effect.Effect<PingLinksListResult, TeamRelayError>;
    readonly listBookmarks: (
      input: PingBookmarksListInput,
    ) => Effect.Effect<PingBookmarksListResult, TeamRelayError>;
    readonly actBookmark: (
      action: PingBookmarkAction,
    ) => Effect.Effect<PingBookmarkActionResult, TeamRelayError>;
    readonly createUploadUrl: (
      input: PingFileUploadUrlInput,
    ) => Effect.Effect<PingFileUploadUrlResult, TeamRelayError>;
    readonly createDownloadUrl: (
      input: PingFileDownloadUrlInput,
    ) => Effect.Effect<PingFileDownloadUrlResult, TeamRelayError>;
    readonly shareFile: (
      input: PingFileShareInput,
    ) => Effect.Effect<PingFileShareResult, TeamRelayError>;
  }
>()("t3/teamRelay/ping/PingFiles") {}

const turnedOff = new TeamRelayError({
  reason: "disabled",
  detail: "Turn Ping files on in Settings → Labs first.",
});
const refused = (detail: string) => new TeamRelayError({ reason: "refused", detail });

const FILTERS_PER_REQUEST = 10;
const SINGLE_CONVERSATION_SCAN_LIMIT = 500;
const ALL_CONVERSATIONS_SCAN_PER_GROUP = 150;
const BOOKMARKS_QUERY_LIMIT = 500;
const DEFAULT_RESULT_LIMIT = 200;
const HEX64 = /^[0-9a-f]{64}$/;

const attachmentsOfEvent = (event: Pick<NostrEvent, "tags">): Array<TeamRelayAttachment> =>
  event.tags.flatMap((tag) => {
    if (tag[0] !== "imeta") return [];
    const fields = new Map(
      tag.slice(1).map((part) => {
        const space = part.indexOf(" ");
        return [part.slice(0, space), part.slice(space + 1)] as const;
      }),
    );
    const sha256 = fields.get("x");
    if (!sha256 || !HEX64.test(sha256)) return [];
    return [
      {
        sha256,
        name: fields.get("name") ?? sha256.slice(0, 12),
        mime: fields.get("m") ?? "application/octet-stream",
        size: Number(fields.get("size") ?? 0) || 0,
      },
    ];
  });

const attachmentTag = (attachment: TeamRelayAttachment) => [
  "imeta",
  `x ${attachment.sha256}`,
  `m ${attachment.mime}`,
  `size ${attachment.size}`,
  `name ${attachment.name}`,
];

const isReadableConversation = (channel: TeamRelayChatChannel): boolean =>
  channel.kind !== "t3_thread" && (channel.member || channel.kind === "public");

const isPostableConversation = (channel: TeamRelayChatChannel): boolean => {
  if (channel.kind === "t3_thread" || !channel.member || channel.archived === true) return false;
  const cls = teamRelayConversationClass({ _tag: "group", groupId: channel.groupId }, channel.kind);
  return TEAM_RELAY_CONVERSATION_CAPABILITIES[cls].attachmentStorage === "group_blob";
};

const make = Effect.gen(function* () {
  const relay = yield* TeamRelay.TeamRelay;
  const chat = yield* TeamRelayChat.TeamRelayChat;
  const settings = yield* ServerSettings.ServerSettingsService;
  const signer = yield* AssetSigner.AssetSigner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1000)));
  // Remove leftover staged upload/copy files from prior crashed runs.
  yield* cleanupLeftoverPingTempFiles().pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.ignore,
  );

  const requireEnabled = Effect.gen(function* () {
    const current = yield* settings.getSettings.pipe(
      Effect.tapError((cause) => Effect.logDebug("PingFiles failed to read settings.", { cause })),
      Effect.mapError(
        () =>
          new TeamRelayError({
            reason: "failed",
            detail: "Could not read this computer's settings.",
          }),
      ),
    );
    if (!current.pingFeatures.files) return yield* turnedOff;
  });

  const queryDeletedIds = Effect.fn("PingFiles.queryDeletedIds")(function* (
    person: TeamRelayChat.PersonSession,
    groups: ReadonlyArray<string>,
    eventIds: ReadonlyArray<string>,
  ) {
    if (eventIds.length === 0) return new Map<string, Set<string>>();
    const deleted = new Map<string, Set<string>>();
    for (let i = 0; i < eventIds.length; i += 200) {
      const batch = eventIds.slice(i, i + 200);
      const events = yield* person.connection.query([
        { kinds: [KIND.deletion], "#h": [...groups], "#e": batch, limit: batch.length * 2 },
      ]);
      for (const del of events) {
        for (const id of tagValues(del, "e")) {
          const authors = deleted.get(id) ?? new Set<string>();
          authors.add(del.pubkey);
          deleted.set(id, authors);
        }
      }
    }
    return deleted;
  });

  const listFiles = Effect.fn("PingFiles.listFiles")(function* (input: PingFilesListInput) {
    yield* requireEnabled;
    const [overview, person] = yield* Effect.all([chat.overview, chat.personSession], {
      concurrency: "unbounded",
    });

    const readable = overview.channels.filter(isReadableConversation);
    const groups = input.groupId
      ? readable.filter((channel) => channel.groupId === input.groupId).map((c) => c.groupId)
      : readable.map((channel) => channel.groupId);

    if (input.groupId && groups.length === 0) {
      return yield* refused("You can't read files in that conversation.");
    }
    if (groups.length === 0) {
      return { files: [], hasMore: false, scannedMessages: 0 } satisfies PingFilesListResult;
    }

    const perGroup = input.groupId
      ? SINGLE_CONVERSATION_SCAN_LIMIT
      : ALL_CONVERSATIONS_SCAN_PER_GROUP;
    const until = input.before === undefined ? {} : { until: input.before - 1 };
    const rawEvents: Array<NostrEvent> = [];
    const cappedOldest: Array<number> = [];
    for (let i = 0; i < groups.length; i += FILTERS_PER_REQUEST) {
      const slice = groups.slice(i, i + FILTERS_PER_REQUEST);
      const fetched = yield* person.connection.query(
        slice.map((groupId) => ({
          kinds: [KIND.chat],
          "#h": [groupId],
          limit: perGroup,
          ...until,
        })),
      );
      for (const groupId of slice) {
        const groupEvents = fetched.filter((event) => tagValue(event, "h") === groupId);
        if (groupEvents.length >= perGroup) {
          cappedOldest.push(Math.min(...groupEvents.map((event) => event.created_at)));
        }
      }
      rawEvents.push(...fetched);
    }
    const hitScanCap = cappedOldest.length > 0;
    const scanNextBefore = hitScanCap ? Math.max(...cappedOldest) : undefined;

    const withAttachments = rawEvents.filter(
      (event) =>
        event.kind === KIND.chat &&
        !isBookmarkEvent(event) &&
        event.tags.some((tag) => tag[0] === "imeta"),
    );
    const deleted = yield* queryDeletedIds(
      person,
      groups,
      withAttachments.map((event) => event.id),
    );

    const mainOf = (pubkey: string) =>
      overview.people.find((person) => person.pubkey === pubkey)?.sameAs ?? pubkey;
    const allFiles: Array<PingFileEntry> = [];
    for (const event of withAttachments) {
      if (deleted.get(event.id)?.has(event.pubkey)) continue;
      const groupId = tagValue(event, "h");
      if (!groupId || !groups.includes(groupId)) continue;
      const author = mainOf(event.pubkey);
      for (const attachment of attachmentsOfEvent(event)) {
        allFiles.push({
          sha256: attachment.sha256,
          name: attachment.name,
          mime: attachment.mime,
          size: attachment.size,
          category: classifyPingFile(attachment),
          groupId,
          messageId: event.id,
          author,
          createdAt: event.created_at,
        });
      }
    }

    allFiles.sort((a, b) => b.createdAt - a.createdAt || a.messageId.localeCompare(b.messageId));
    const query = input.query?.trim().toLowerCase() ?? "";
    const targetAuthor = input.author ? mainOf(input.author) : null;
    const filtered = allFiles.filter((file) => {
      if (input.groupId !== undefined && file.groupId !== input.groupId) return false;
      if (input.category !== undefined && file.category !== input.category) return false;
      if (targetAuthor !== null && mainOf(file.author) !== targetAuthor) return false;
      if (query !== "" && !file.name.toLowerCase().includes(query)) return false;
      return true;
    });
    const limit = input.limit ?? DEFAULT_RESULT_LIMIT;
    const files = filtered.slice(0, limit);
    const hasMore = hitScanCap || filtered.length > limit;
    const nextBefore = filtered.length > limit ? files.at(-1)?.createdAt : scanNextBefore;
    return {
      files,
      hasMore,
      ...(hasMore && nextBefore !== undefined ? { nextBefore } : {}),
      scannedMessages: rawEvents.length,
    } satisfies PingFilesListResult;
  });

  const listLinks = Effect.fn("PingFiles.listLinks")(function* (input: PingLinksListInput) {
    yield* requireEnabled;
    const [overview, person] = yield* Effect.all([chat.overview, chat.personSession], {
      concurrency: "unbounded",
    });
    const channel = overview.channels.find((candidate) => candidate.groupId === input.groupId);
    if (!channel || !isReadableConversation(channel)) {
      return yield* refused("You can't read links in that conversation.");
    }

    const until = input.before === undefined ? {} : { until: input.before - 1 };
    const rawEvents = yield* person.connection.query([
      {
        kinds: [KIND.chat],
        "#h": [input.groupId],
        limit: SINGLE_CONVERSATION_SCAN_LIMIT,
        ...until,
      },
    ]);
    const hitScanCap = rawEvents.length >= SINGLE_CONVERSATION_SCAN_LIMIT;
    const scanNextBefore =
      hitScanCap && rawEvents.length > 0
        ? Math.min(...rawEvents.map((event) => event.created_at))
        : undefined;
    const visible = rawEvents.filter(
      (event) =>
        event.kind === KIND.chat &&
        tagValue(event, "h") === input.groupId &&
        !isBookmarkEvent(event),
    );
    const ids = visible.map((event) => event.id);
    const [deleted, edits] = yield* Effect.all(
      [
        queryDeletedIds(person, [input.groupId], ids),
        ids.length > 0
          ? person.connection.query([
              { kinds: [KIND.messageEdit], "#h": [input.groupId], "#d": ids, limit: ids.length },
            ])
          : Effect.succeed([] as ReadonlyArray<NostrEvent>),
      ],
      { concurrency: "unbounded" },
    );

    const latestEdit = new Map<string, NostrEvent>();
    for (const edit of edits) {
      const target = tagValue(edit, "d");
      if (!target) continue;
      const held = latestEdit.get(target);
      if (
        !held ||
        edit.created_at > held.created_at ||
        (edit.created_at === held.created_at && edit.id < held.id)
      ) {
        latestEdit.set(target, edit);
      }
    }

    const query = input.query?.trim().toLowerCase() ?? "";
    const links: Array<PingLinkEntry> = [];
    const sorted = [...visible].sort(
      (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
    );
    for (const event of sorted) {
      if (deleted.get(event.id)?.has(event.pubkey)) continue;
      const edit = latestEdit.get(event.id);
      const content = edit && edit.pubkey === event.pubkey ? edit.content : event.content;
      const extracted = extractPingLinks(content);
      if (extracted.length === 0) continue;
      const author =
        overview.people.find((person) => person.pubkey === event.pubkey)?.sameAs ?? event.pubkey;
      const excerpt = content.trim().replace(/\s+/gu, " ").slice(0, 180);
      for (const link of extracted) {
        if (
          query !== "" &&
          !link.url.toLowerCase().includes(query) &&
          !link.host.toLowerCase().includes(query) &&
          !(link.label?.toLowerCase().includes(query) ?? false) &&
          !excerpt.toLowerCase().includes(query)
        ) {
          continue;
        }
        links.push({
          url: link.url,
          host: link.host,
          ...(link.label ? { label: link.label } : {}),
          groupId: input.groupId,
          messageId: event.id,
          author,
          createdAt: event.created_at,
          excerpt,
        });
      }
    }

    const limit = input.limit ?? DEFAULT_RESULT_LIMIT;
    const slicedLinks = links.slice(0, limit);
    const hasMore = hitScanCap || links.length > limit;
    const nextBefore = links.length > limit ? slicedLinks.at(-1)?.createdAt : scanNextBefore;
    return {
      links: slicedLinks,
      hasMore,
      ...(hasMore && nextBefore !== undefined ? { nextBefore } : {}),
      scannedMessages: rawEvents.length,
    } satisfies PingLinksListResult;
  });

  const loadBookmarks = Effect.fn("PingFiles.loadBookmarks")(function* (
    person: TeamRelayChat.PersonSession,
    groupId: string,
  ) {
    const [events, reactions] = yield* Effect.all(
      [
        person.connection.query([
          {
            kinds: [KIND.chat],
            "#h": [groupId],
            "#t": [BOOKMARK_TOPIC],
            limit: BOOKMARKS_QUERY_LIMIT,
          },
        ]),
        person.connection.query([
          {
            kinds: [KIND.reaction],
            "#h": [groupId],
            "#t": [BOOKMARK_STATE_TOPIC],
            limit: BOOKMARKS_QUERY_LIMIT,
          },
        ]),
      ],
      { concurrency: "unbounded" },
    );
    const ids = events.map((event) => event.id);
    const deletedMap = yield* queryDeletedIds(person, [groupId], ids);
    const deletedIds = new Set<string>();
    for (const event of events) {
      if (deletedMap.get(event.id)?.has(event.pubkey)) deletedIds.add(event.id);
    }
    return projectBookmarks({ groupId, events, reactions, deletedIds });
  });

  const listBookmarks = Effect.fn("PingFiles.listBookmarks")(function* (
    input: PingBookmarksListInput,
  ) {
    yield* requireEnabled;
    const [overview, person] = yield* Effect.all([chat.overview, chat.personSession], {
      concurrency: "unbounded",
    });
    const channel = overview.channels.find((candidate) => candidate.groupId === input.groupId);
    if (!channel || !isReadableConversation(channel)) {
      return yield* refused("You can't read bookmarks in that conversation.");
    }
    const { bookmarks, folders } = yield* loadBookmarks(person, input.groupId);
    return { groupId: input.groupId, bookmarks, folders } satisfies PingBookmarksListResult;
  });

  const actBookmark = Effect.fn("PingFiles.actBookmark")(function* (action: PingBookmarkAction) {
    yield* requireEnabled;
    const [overview, person] = yield* Effect.all([chat.overview, chat.personSession], {
      concurrency: "unbounded",
    });
    const channel = overview.channels.find((candidate) => candidate.groupId === action.groupId);
    if (!channel || !isPostableConversation(channel)) {
      return yield* refused("You can't edit bookmarks in that conversation.");
    }

    const current = yield* loadBookmarks(person, action.groupId);
    const now = yield* nowSeconds;
    let createdAt = now;
    let draft: {
      readonly kind: number;
      readonly tags: ReadonlyArray<ReadonlyArray<string>>;
      readonly content: string;
    };

    switch (action._tag) {
      case "upsertBookmark": {
        const parsed = parseSafeHttpUrl(action.url);
        if (!parsed) return yield* refused("Enter a valid http:// or https:// URL.");
        const existing = action.id
          ? current.bookmarks.find((item) => item.id === action.id)
          : undefined;
        if (existing) createdAt = Math.max(now, existing.updatedAt + 1);
        const id = action.id ?? `bm_${bytesToHex(randomBytes(8))}`;
        const folderId =
          action.folderId === undefined
            ? existing?.folderId
            : action.folderId === null
              ? undefined
              : current.folders.some((folder) => folder.id === action.folderId)
                ? action.folderId
                : yield* refused("That bookmark folder no longer exists.");
        const emoji = action.emoji === undefined ? existing?.emoji : action.emoji;
        draft = bookmarkDraft({
          groupId: action.groupId,
          id,
          url: parsed.href,
          title: action.title.trim(),
          emoji,
          folderId,
        });
        break;
      }
      case "removeBookmark": {
        const existing = current.bookmarks.find((item) => item.id === action.id);
        if (!existing) return yield* refused("That bookmark isn't here anymore.");
        createdAt = Math.max(now, existing.updatedAt + 1);
        draft = bookmarkRemoveDraft({
          groupId: action.groupId,
          targetEventId: existing.eventId,
          itemId: existing.id,
        });
        break;
      }
      case "upsertFolder": {
        const existing = action.id
          ? current.folders.find((item) => item.id === action.id)
          : undefined;
        if (existing) createdAt = Math.max(now, existing.updatedAt + 1);
        const id = action.id ?? `bf_${bytesToHex(randomBytes(8))}`;
        const emoji = action.emoji === undefined ? existing?.emoji : action.emoji;
        draft = bookmarkFolderDraft({
          groupId: action.groupId,
          id,
          name: action.name.trim(),
          emoji,
        });
        break;
      }
      case "removeFolder": {
        const existing = current.folders.find((item) => item.id === action.id);
        if (!existing) return yield* refused("That bookmark folder isn't here anymore.");
        createdAt = Math.max(now, existing.updatedAt + 1);
        draft = bookmarkRemoveDraft({
          groupId: action.groupId,
          targetEventId: existing.eventId,
          itemId: existing.id,
        });
        break;
      }
    }

    const event = signEvent(person.secretKey, {
      kind: draft.kind,
      tags: draft.tags,
      content: draft.content,
      created_at: createdAt,
    });
    yield* person.connection.publish(event);
    const updated = yield* loadBookmarks(person, action.groupId);
    return {
      groupId: action.groupId,
      eventId: event.id,
      bookmarks: updated.bookmarks,
      folders: updated.folders,
    } satisfies PingBookmarkActionResult;
  });

  const createUploadUrl = Effect.fn("PingFiles.createUploadUrl")(function* (
    input: PingFileUploadUrlInput,
  ) {
    yield* requireEnabled;
    if (input.size <= 0) return yield* refused("The file is empty.");
    if (input.size > PING_FILES_MAX_UPLOAD_BYTES) {
      return yield* new TeamRelayError({
        reason: "too-large",
        detail: `Files are at most ${Math.floor(PING_FILES_MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      });
    }
    const overview = yield* chat.overview;
    const channel = overview.channels.find((candidate) => candidate.groupId === input.groupId);
    if (!channel || !isPostableConversation(channel)) {
      return yield* refused("You can't upload files to that conversation.");
    }
    return yield* issuePingUploadUrl(input).pipe(
      Effect.provideService(AssetSigner.AssetSigner, signer),
    );
  });

  const createDownloadUrl = Effect.fn("PingFiles.createDownloadUrl")(function* (
    input: PingFileDownloadUrlInput,
  ) {
    yield* requireEnabled;
    // Ensure credentials exist before minting; Blossom itself enforces per-channel read access on GET.
    yield* relay.credentials;
    return yield* issuePingDownloadUrl(input).pipe(
      Effect.provideService(AssetSigner.AssetSigner, signer),
    );
  });

  const shareFile = Effect.fn("PingFiles.shareFile")(function* (input: PingFileShareInput) {
    yield* requireEnabled;
    const [overview, person, credentials] = yield* Effect.all(
      [chat.overview, chat.personSession, relay.credentials],
      { concurrency: "unbounded" },
    );
    const source = overview.channels.find((c) => c.groupId === input.sourceGroupId);
    if (!source || !isReadableConversation(source)) {
      return yield* refused("You can't read files from that conversation.");
    }
    const destination = overview.channels.find((c) => c.groupId === input.destinationGroupId);
    if (!destination || !isPostableConversation(destination)) {
      return yield* refused("You can't share files into that conversation.");
    }
    if (source.groupId !== destination.groupId) {
      const copied = yield* streamCopyBlossomBlob({
        relayUrl: credentials.url,
        secretKey: credentials.secretKey,
        sha256: input.attachment.sha256,
        destinationGroupId: destination.groupId,
        mime: input.attachment.mime,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HttpClient.HttpClient, http),
      );
      if (copied.sha256 !== input.attachment.sha256) {
        return yield* new TeamRelayError({
          reason: "failed",
          detail: "The copied file did not match its hash.",
        });
      }
    }
    const event = signEvent(person.secretKey, {
      kind: KIND.chat,
      created_at: yield* nowSeconds,
      tags: [["h", destination.groupId], attachmentTag(input.attachment)],
      content: input.comment?.trim() ?? "",
    });
    yield* person.connection.publish(event);
    return { groupId: destination.groupId, eventId: event.id } satisfies PingFileShareResult;
  });

  return PingFiles.of({
    listFiles,
    listLinks,
    listBookmarks,
    actBookmark,
    createUploadUrl,
    createDownloadUrl,
    shareFile,
  });
});

export const layer = Layer.effect(PingFiles, make);
