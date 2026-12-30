import { describe, expect, it } from "@effect/vitest";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  ALICE_KEY,
  BOB_KEY,
  makeFakeRelay,
  memorySecrets,
  NOW,
  RELAY_URL,
  type FakeRelay,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { KIND, signEvent } from "../nostr.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import * as PingFiles from "./PingFiles.ts";
import {
  streamCopyBlossomBlob,
  streamDownloadFromBlossom,
  streamUploadToBlossom,
} from "./PingFilesBlossom.ts";
import {
  bookmarkDraft,
  bookmarkFolderDraft,
  bookmarkRemoveDraft,
  isBookmarkEvent,
  isBookmarkReaction,
  projectBookmarks,
} from "./PingFilesBookmarks.ts";
import { issuePingDownloadUrl, layerPingFileDownloadRoute } from "./PingFilesHttp.ts";

const openFiles = (fake: FakeRelay, filesEnabled: boolean) => {
  const files = new Map<string, Uint8Array>([["team-relay-nostr-key", ALICE_KEY]]);
  const secrets = memorySecrets(files);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    NodeFileSystem.layer,
    NodePath.layer,
    ServerSettings.ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      pingFeatures: { files: filesEnabled },
    }),
    secrets,
    AssetSigner.layer.pipe(Layer.provide(Layer.mergeAll(secrets, NodeCrypto.layerMac))),
  );
  return PingFiles.layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provideMerge(TeamRelay.layer),
    Layer.provideMerge(base),
    Layer.fresh,
    Layer.build,
    Effect.map((context) => ({
      pingFiles: Context.get(context, PingFiles.PingFiles),
      chat: Context.get(context, TeamRelayChat.TeamRelayChat),
    })),
  );
};

describe("PingFilesBookmarks wire projection", () => {
  it("projects folders, bookmarks, edits and kind 7 removals, ungrouping orphaned bookmarks", () => {
    const folder = signEvent(ALICE_KEY, {
      ...bookmarkFolderDraft({
        groupId: "general",
        id: "bf_12345678",
        name: "Runbooks",
        emoji: "📁",
      }),
      created_at: 100,
    });
    const bm1 = signEvent(ALICE_KEY, {
      ...bookmarkDraft({
        groupId: "general",
        id: "bm_11111111",
        url: "https://docs.example.com/v1",
        title: "Old title",
        folderId: "bf_12345678",
      }),
      created_at: 101,
    });
    const bm1Updated = signEvent(BOB_KEY, {
      ...bookmarkDraft({
        groupId: "general",
        id: "bm_11111111",
        url: "https://docs.example.com/v2",
        title: "New title",
        emoji: "📌",
        folderId: "bf_12345678",
      }),
      created_at: 105,
    });
    const bm2 = signEvent(BOB_KEY, {
      ...bookmarkDraft({
        groupId: "general",
        id: "bm_22222222",
        url: "https://status.example.com",
        title: "Status",
      }),
      created_at: 102,
    });
    const removeBm2 = signEvent(ALICE_KEY, {
      ...bookmarkRemoveDraft({
        groupId: "general",
        targetEventId: bm2.id,
        itemId: "bm_22222222",
      }),
      created_at: 106,
    });

    expect(isBookmarkEvent(bm1)).toBe(true);
    expect(isBookmarkEvent(folder)).toBe(true);
    expect(isBookmarkReaction(removeBm2)).toBe(true);

    const active = projectBookmarks({
      groupId: "general",
      events: [folder, bm1, bm1Updated, bm2],
      reactions: [removeBm2],
    });
    expect(active.folders).toHaveLength(1);
    expect(active.bookmarks).toHaveLength(1);
    expect(active.bookmarks[0]).toMatchObject({
      id: "bm_11111111",
      title: "New title",
      url: "https://docs.example.com/v2",
      emoji: "📌",
      folderId: "bf_12345678",
    });

    // Removing the folder leaves its bookmark visible ungrouped.
    const removeFolder = signEvent(BOB_KEY, {
      ...bookmarkRemoveDraft({
        groupId: "general",
        targetEventId: folder.id,
        itemId: "bf_12345678",
      }),
      created_at: 110,
    });
    const afterFolderRemoved = projectBookmarks({
      groupId: "general",
      events: [folder, bm1, bm1Updated, bm2],
      reactions: [removeBm2, removeFolder],
    });
    expect(afterFolderRemoved.folders).toHaveLength(0);
    expect(afterFolderRemoved.bookmarks).toHaveLength(1);
    expect(afterFolderRemoved.bookmarks[0]?.folderId).toBeUndefined();
  });
});

describe("PingFiles service and chat filtering", () => {
  it.effect("refuses all PingFiles calls when pingFeatures.files is off", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeRelay({ checkLevels: true });
      const { pingFiles } = yield* openFiles(fake, false);
      const exit = yield* Effect.exit(pingFiles.listFiles({}));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
        expect(exit.cause.reasons[0].error.reason).toBe("disabled");
      }
    }),
  );

  it.effect("hides channel bookmarks from chat history, overview previews and unread counts", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeRelay({ checkLevels: true });
      const { chat, pingFiles } = yield* openFiles(fake, true);
      const { groupId } = yield* chat.act({
        _tag: "createChannel",
        name: "general",
        private: false,
      });
      yield* fake.addMember(groupId!, "bob");
      const normal = signEvent(BOB_KEY, {
        kind: KIND.chat,
        created_at: NOW,
        tags: [["h", groupId!]],
        content: "Hello team",
      });
      const bookmark = signEvent(BOB_KEY, {
        ...bookmarkDraft({
          groupId: groupId!,
          id: "bm_abcdefgh",
          url: "https://docs.example.com",
          title: "Docs",
        }),
        created_at: NOW + 10,
      });
      fake.events.push(normal, bookmark);

      const overview = yield* chat.overview;
      const general = overview.channels.find((c) => c.groupId === groupId)!;
      expect(general.unreadCount).toBe(1);
      expect(general.lastMessage?.text).toBe("Hello team");

      const history = yield* chat.history({ conversation: { _tag: "group", groupId: groupId! } });
      expect(history.messages.map((m) => m.id)).toEqual([normal.id]);

      const listed = yield* pingFiles.listBookmarks({ groupId: groupId! });
      expect(listed.bookmarks.map((b) => b.title)).toEqual(["Docs"]);
    }),
  );

  it.effect(
    "lists files across conversations and links per conversation, excluding deleted and bookmark events",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakeRelay({ checkLevels: true });
        const { chat, pingFiles } = yield* openFiles(fake, true);
        const general = (yield* chat.act({
          _tag: "createChannel",
          name: "general",
          private: false,
        })).groupId!;
        const design = (yield* chat.act({
          _tag: "createChannel",
          name: "design",
          private: true,
        })).groupId!;
        yield* fake.addMember(general, "bob");
        yield* fake.addMember(design, "bob");

        const sha1 = "1".repeat(64);
        const sha2 = "2".repeat(64);
        const msg1 = signEvent(ALICE_KEY, {
          kind: KIND.chat,
          created_at: NOW,
          tags: [
            ["h", general],
            ["imeta", `x ${sha1}`, "m application/pdf", "size 1024", "name spec.pdf"],
          ],
          content: "Read [Spec](https://spec.example.com/v1)!",
        });
        const msg2 = signEvent(BOB_KEY, {
          kind: KIND.chat,
          created_at: NOW + 5,
          tags: [
            ["h", design],
            ["imeta", `x ${sha2}`, "m image/png", "size 2048", "name mock.png"],
          ],
          content: "Mockup attached",
        });
        const bookmark = signEvent(ALICE_KEY, {
          ...bookmarkDraft({
            groupId: general,
            id: "bm_99999999",
            url: "https://bookmark-only.example.com",
            title: "Not a chat link",
          }),
          created_at: NOW + 8,
        });
        fake.events.push(msg1, msg2, bookmark);

        const all = yield* pingFiles.listFiles({});
        expect(all.files.map((f) => f.name)).toEqual(["mock.png", "spec.pdf"]);

        const pdfs = yield* pingFiles.listFiles({ category: "pdf", query: "spec" });
        expect(pdfs.files.map((f) => f.name)).toEqual(["spec.pdf"]);

        const links = yield* pingFiles.listLinks({ groupId: general });
        expect(links.links).toHaveLength(1);
        expect(links.links[0]).toMatchObject({
          url: "https://spec.example.com/v1",
          label: "Spec",
          host: "spec.example.com",
        });
      }),
  );

  it.effect(
    "adds, updates and removes bookmarks and folders via actBookmark and rejects unsafe URLs",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakeRelay({ checkLevels: true });
        const { chat, pingFiles } = yield* openFiles(fake, true);
        const groupId = (yield* chat.act({
          _tag: "createChannel",
          name: "general",
          private: false,
        })).groupId!;

        const badUrl = yield* Effect.exit(
          pingFiles.actBookmark({
            _tag: "upsertBookmark",
            groupId,
            url: "javascript:alert(1)",
            title: "Nope",
          }),
        );
        expect(Exit.isFailure(badUrl)).toBe(true);

        const createdFolder = yield* pingFiles.actBookmark({
          _tag: "upsertFolder",
          groupId,
          name: "Docs",
          emoji: "📚",
        });
        const folderId = createdFolder.folders[0]!.id;

        const createdBookmark = yield* pingFiles.actBookmark({
          _tag: "upsertBookmark",
          groupId,
          url: "https://example.com/guide",
          title: "Guide",
          folderId,
        });
        expect(createdBookmark.bookmarks).toHaveLength(1);
        expect(createdBookmark.bookmarks[0]?.folderId).toBe(folderId);

        const removed = yield* pingFiles.actBookmark({
          _tag: "removeBookmark",
          groupId,
          id: createdBookmark.bookmarks[0]!.id,
        });
        expect(removed.bookmarks).toHaveLength(0);
      }),
  );
});

describe("PingFilesBlossom streaming and PingFilesHttp security headers", () => {
  it.effect("streams upload, copy and bounded download with sandbox CSP and safe MIME types", () =>
    Effect.gen(function* () {
      const store = new Map<string, { bytes: Uint8Array; mime: string; groups: Set<string> }>();
      let lastUploadContentLength: string | undefined;

      const streamingHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.gen(function* () {
            const url = new URL(request.url);
            if (url.pathname === "/upload" && request.method === "PUT") {
              lastUploadContentLength = request.headers["content-length"];
              const chunks =
                request.body._tag === "Stream"
                  ? yield* Stream.runCollect(Stream.orDie(request.body.stream))
                  : request.body._tag === "Uint8Array"
                    ? [request.body.body]
                    : [];
              const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
              const bytes = new Uint8Array(total);
              let offset = 0;
              for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
              }
              const digest = bytesToHex(sha256(bytes));
              const mime = request.headers["content-type"] ?? "application/octet-stream";
              const existing = store.get(digest) ?? { bytes, mime, groups: new Set<string>() };
              existing.groups.add("uploaded");
              store.set(digest, existing);
              return HttpClientResponse.fromWeb(
                request,
                Response.json({ sha256: digest, size: bytes.byteLength }, { status: 200 }),
              );
            }
            const sha = url.pathname.slice(1);
            const blob = store.get(sha);
            if (!blob) {
              return HttpClientResponse.fromWeb(
                request,
                new Response("Not found", { status: 404 }),
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(blob.bytes, {
                status: 200,
                headers: {
                  "content-type": blob.mime,
                  "content-length": String(blob.bytes.byteLength),
                },
              }),
            );
          }),
        ),
      );

      const payload = new TextEncoder().encode("<script>alert('xss')</script>".repeat(40));
      const deps = Layer.mergeAll(streamingHttp, NodeFileSystem.layer, NodePath.layer);

      const uploaded = yield* streamUploadToBlossom({
        relayUrl: RELAY_URL,
        secretKey: ALICE_KEY,
        groupId: "general",
        mime: "text/html",
        expectedSize: payload.byteLength,
        bodyStream: Stream.fromIterable([payload.subarray(0, 100), payload.subarray(100)]),
      }).pipe(Effect.provide(deps));

      expect(lastUploadContentLength).toBe(String(payload.byteLength));
      expect(uploaded.sha256).toBe(bytesToHex(sha256(payload)));
      expect(uploaded.size).toBe(payload.byteLength);

      const copied = yield* streamCopyBlossomBlob({
        relayUrl: RELAY_URL,
        secretKey: ALICE_KEY,
        sha256: uploaded.sha256,
        destinationGroupId: "design",
        mime: "text/html",
      }).pipe(Effect.provide(deps));
      expect(copied.sha256).toBe(uploaded.sha256);

      const downloaded = yield* streamDownloadFromBlossom({
        relayUrl: RELAY_URL,
        secretKey: ALICE_KEY,
        sha256: uploaded.sha256,
      }).pipe(Effect.provide(deps));
      expect(downloaded.contentLength).toBe(payload.byteLength);

      // Verify HTTP download route applies sandbox CSP, nosniff, no-store, safe MIME and maxBytes.
      const files = new Map<string, Uint8Array>([["team-relay-nostr-key", ALICE_KEY]]);
      const secrets = memorySecrets(files);
      const signerLayer = AssetSigner.layer.pipe(
        Layer.provide(Layer.mergeAll(secrets, NodeCrypto.layerMac)),
      );
      const minted = yield* issuePingDownloadUrl({
        sha256: uploaded.sha256,
        name: "evil.html",
        mime: "text/html",
        maxBytes: 64,
      }).pipe(Effect.provide(signerLayer));

      const fake = yield* makeFakeRelay({ checkLevels: true });
      const routeDeps = Layer.mergeAll(
        streamingHttp,
        signerLayer,
        ServerSettings.ServerSettingsService.layerTest({
          teamRelayUrl: RELAY_URL,
          pingFeatures: { files: true },
        }),
        TeamRelay.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              streamingHttp,
              fake.socket,
              secrets,
              ServerSettings.ServerSettingsService.layerTest({ teamRelayUrl: RELAY_URL }),
            ),
          ),
        ),
      );
      const app = yield* HttpRouter.toHttpEffect(layerPingFileDownloadRoute);
      const response = yield* app.pipe(
        Effect.provide(routeDeps),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(new Request(`http://127.0.0.1${minted.relativeUrl}`)),
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers["content-type"]).toBe("text/plain; charset=utf-8");
      expect(response.headers["content-length"]).toBe("64");
    }),
  );
});
