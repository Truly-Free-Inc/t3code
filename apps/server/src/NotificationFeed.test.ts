import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import { makeNotificationFeed } from "./NotificationFeed.ts";

it.effect(
  "persists history, keeps read questions actionable and resolves them only on answer",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const feed = yield* makeNotificationFeed;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES ('t','p','Release','codex','full-access','default','2026','2026','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES ('q','t','n','user_input','pending','2026-01-01T00:00:00Z','{}')`;
      expect(yield* feed.list).toMatchObject([{ pending: true, read: false, title: "Release" }]);
      yield* feed.update({ action: "read", ids: ["request:q"] });
      yield* feed.update({ action: "clear", ids: ["request:q"] });
      expect(yield* (yield* makeNotificationFeed).list).toMatchObject([
        { read: true, pending: true },
      ]);
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status='resolved' WHERE runtime_request_id='q'`;
      expect(yield* feed.list).toMatchObject([{ read: true, pending: false }]);
      yield* feed.update({ action: "clear", ids: ["request:q"] });
      expect(yield* feed.list).toEqual([]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
);

it.effect(
  "thread visits only read results through the visit, and replay does not revive dismissed results",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const feed = yield* makeNotificationFeed;
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
 VALUES ('t','p','Release','codex','full-access','default','2026','2026','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
 VALUES ('a','t',1,'codex','failed','2026','2026-01-01T00:00:00Z','{}'),('b','t',2,'codex','interrupted','2026','2026-01-02T00:00:00Z','{}')`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"lastVisitedAt":"2026-01-01T12:00:00Z"}' WHERE thread_id='t'`;
      expect(yield* feed.list).toMatchObject([
        { kind: "Interrupted", read: false },
        { kind: "Failed", read: true },
      ]);
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('message:pr-watch:42','t','user',0,'2026-01-03T00:00:00Z','2026-01-03T00:00:00Z',
        '{"notification":{"source":{"kind":"monitor","pullRequest":{"host":"github.com","repository":"org/app","number":42}},"summary":"Checks failed"}}')`;
      expect((yield* feed.list)[0]).toMatchObject({
        kind: "PR watch",
        title: "Checks failed",
        target: expect.stringContaining('"number":42'),
      });
      yield* feed.update({ action: "dismiss", ids: ["run:b", "message:message:pr-watch:42"] });
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='interrupted' WHERE run_id='b'`;
      expect(yield* feed.list).toMatchObject([{ id: "run:a" }]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
);

it.effect("deduplicates devices and bounds retained history while keeping pending requests", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const feed = yield* makeNotificationFeed;
    const ping = {
      action: "record",
      kind: "Ping",
      target: "g:abc",
      title: "New message",
      id: "m",
      at: 1000,
    } as const;
    yield* feed.update(ping);
    yield* feed.update(ping);
    expect(yield* feed.list).toHaveLength(1);
    yield* feed.onChatAction({ _tag: "markAllRead" });
    expect(yield* feed.list).toMatchObject([{ read: true }]);
    yield* sql`INSERT INTO notifications(id,kind,at,title,pending) VALUES ('wait','Approval',0,'Approve',1)`;
    yield* sql`WITH RECURSIVE history(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM history WHERE i<505)
 INSERT INTO notifications(id,kind,at,title) SELECT 'id:'||i,'Update',2000+i,'Update' FROM history`;
    const rows = yield* feed.list;
    expect(rows).toHaveLength(500);
    expect(rows.at(-1)).toMatchObject({ id: "wait", pending: true });
  }).pipe(Effect.provide(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer)))),
);
