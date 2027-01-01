import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Capture transitions in the same transaction even without a connected device. Keep only
// references to threads, never their messages, request arguments or provider responses.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE notifications (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      at INTEGER NOT NULL,
      thread_id TEXT,
      title TEXT,
      target TEXT,
      pending INTEGER NOT NULL DEFAULT 0,
      seen INTEGER NOT NULL DEFAULT 0,
      dismissed INTEGER NOT NULL DEFAULT 0
    )
  `;
  yield* sql`CREATE INDEX notification_thread ON notifications(thread_id) WHERE thread_id IS NOT NULL`;
  yield* sql`CREATE INDEX notification_time ON notifications(pending DESC, at DESC)`;
  yield* sql`CREATE TABLE notification_revision (revision INTEGER NOT NULL)`;
  yield* sql`INSERT INTO notification_revision VALUES(0)`;
  yield* sql`
    CREATE TRIGGER notification_add AFTER INSERT ON notifications BEGIN
      UPDATE notification_revision SET revision = revision + 1;
      DELETE FROM notifications WHERE rowid IN (
        SELECT rowid FROM notifications ORDER BY pending DESC, at DESC LIMIT -1 OFFSET 500
      );
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_change AFTER UPDATE ON notifications BEGIN
      UPDATE notification_revision SET revision = revision + 1;
    END
  `;

  // A restored projection can insert an already finished run. Replays keep its read state.
  for (const action of ["INSERT", "UPDATE OF status, completed_at"]) {
    yield* sql.unsafe(`
      CREATE TRIGGER notification_run_${action.split(" ")[0]} AFTER ${action} ON orchestration_v2_projection_runs
      WHEN NEW.completed_at IS NOT NULL AND NEW.status IN ('failed','completed','interrupted','cancelled')
      BEGIN
        INSERT INTO notifications(id, thread_id, kind, at)
        VALUES ('run:' || NEW.run_id, NEW.thread_id, upper(substr(NEW.status,1,1)) || substr(NEW.status,2),
                CAST(unixepoch(NEW.completed_at,'subsec') * 1000 AS INTEGER))
        ON CONFLICT(id) DO NOTHING;
      END
    `);
  }
  yield* sql`
    CREATE TRIGGER notification_question AFTER INSERT ON orchestration_v2_projection_runtime_requests
    WHEN NEW.status = 'pending' AND NEW.kind NOT IN ('dynamic_tool_call','auth_refresh')
    BEGIN
      INSERT INTO notifications(id, thread_id, kind, at, pending)
      VALUES ('request:' || NEW.runtime_request_id, NEW.thread_id,
              CASE WHEN NEW.kind IN ('user_input','mcp-elicitation') THEN 'Question' ELSE 'Approval' END,
              CAST(unixepoch(NEW.created_at,'subsec') * 1000 AS INTEGER), 1)
      ON CONFLICT(id) DO NOTHING;
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_answer AFTER UPDATE OF status ON orchestration_v2_projection_runtime_requests
    WHEN NEW.status != 'pending' AND OLD.status = 'pending' BEGIN
      UPDATE notifications SET pending = 0, seen = 1 WHERE id = 'request:' || NEW.runtime_request_id;
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_visit AFTER UPDATE OF payload_json ON orchestration_v2_projection_threads
    WHEN EXISTS(SELECT 1 FROM notifications WHERE thread_id = NEW.thread_id AND (seen = 0 OR pending = 1))
      AND json_valid(NEW.payload_json)
    BEGIN
      UPDATE notifications SET seen = 1,
        pending = CASE WHEN NEW.archived_at IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN 0 ELSE pending END
      WHERE thread_id = NEW.thread_id AND (
        NEW.archived_at IS NOT NULL OR NEW.deleted_at IS NOT NULL OR
        (seen = 0 AND (
          at <= unixepoch(json_extract(NEW.payload_json,'$.lastVisitedAt'),'subsec') * 1000 OR
          at <= unixepoch(json_extract(NEW.payload_json,'$.settledAt'),'subsec') * 1000
        ))
      );
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_message AFTER INSERT ON orchestration_v2_projection_messages
    WHEN NEW.role = 'user' AND json_valid(NEW.payload_json) AND
      (NEW.message_id GLOB 'tandem-ping:*' OR json_extract(NEW.payload_json, '$.notification.source.kind') IS NOT NULL)
    BEGIN
      INSERT INTO notifications(id, thread_id, kind, at, title, target)
      SELECT 'message:' || NEW.message_id, NEW.thread_id,
        CASE
          WHEN NEW.message_id GLOB 'tandem-ping:*' THEN 'Tandem'
          WHEN pr IS NOT NULL THEN 'PR watch'
          WHEN source = 'monitor' THEN 'Monitor'
          WHEN source = 'system' THEN 'System'
          ELSE 'Background work'
        END,
        CAST(unixepoch(NEW.created_at, 'subsec') * 1000 AS INTEGER),
        substr(json_extract(NEW.payload_json, '$.notification.summary'), 1, 240),
        CASE WHEN pr IS NOT NULL THEN json_object(
          'host', json_extract(pr, '$.host'), 'repository', json_extract(pr, '$.repository'),
          'number', json_extract(pr, '$.number'), 'projectId', t.project_id
        ) END
      FROM orchestration_v2_projection_threads t, (
        SELECT json_extract(NEW.payload_json,'$.notification.source.kind') AS source,
               json_extract(NEW.payload_json,'$.notification.source.pullRequest') AS pr
      )
      WHERE t.thread_id = NEW.thread_id
      ON CONFLICT(id) DO NOTHING;
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_card AFTER INSERT ON orchestration_v2_projection_turn_items
    WHEN NEW.type IN ('secret_request','link_request') AND NEW.status = 'waiting' BEGIN
      INSERT INTO notifications(id, thread_id, kind, at, pending)
      VALUES ('card:' || NEW.turn_item_id, NEW.thread_id, 'Question',
              CAST(unixepoch(NEW.updated_at,'subsec') * 1000 AS INTEGER), 1)
      ON CONFLICT(id) DO NOTHING;
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_card_answer AFTER UPDATE OF status ON orchestration_v2_projection_turn_items
    WHEN OLD.type IN ('secret_request','link_request') AND OLD.status = 'waiting' AND NEW.status != 'waiting'
    BEGIN
      UPDATE notifications SET pending = 0, seen = 1 WHERE id = 'card:' || NEW.turn_item_id;
    END
  `;
  yield* sql`
    CREATE TRIGGER notification_task AFTER UPDATE OF last_run_status ON scheduled_tasks
    WHEN NEW.last_run_status IN ('failed','succeeded') AND OLD.last_run_status != NEW.last_run_status
    BEGIN
      INSERT INTO notifications(id, thread_id, title, kind, at)
      VALUES ('task:' || NEW.task_id || ':' || NEW.run_count || ':' || NEW.last_run_status,
              NEW.thread_id, NEW.title,
              (CASE WHEN NEW.bot_id IS NULL THEN 'Task ' ELSE 'Routine ' END) || NEW.last_run_status,
              CAST(unixepoch('subsec') * 1000 AS INTEGER))
      ON CONFLICT(id) DO NOTHING;
    END
  `;
  yield* sql`
    INSERT INTO notifications(id, thread_id, kind, at, pending)
    SELECT 'request:' || r.runtime_request_id, r.thread_id,
           CASE WHEN r.kind IN ('user_input','mcp-elicitation') THEN 'Question' ELSE 'Approval' END,
           CAST(unixepoch(r.created_at,'subsec') * 1000 AS INTEGER), 1
    FROM orchestration_v2_projection_runtime_requests r
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE r.status = 'pending' AND r.kind NOT IN ('dynamic_tool_call','auth_refresh')
      AND t.archived_at IS NULL AND t.deleted_at IS NULL AND unixepoch(r.created_at) IS NOT NULL
    ORDER BY r.created_at DESC LIMIT 500
  `;
  // Seed history from a bounded window without alerting again for old runs on upgrade.
  yield* sql`
    INSERT INTO notifications(id, thread_id, kind, at, seen)
    SELECT 'run:' || run_id, thread_id, upper(substr(status,1,1)) || substr(status,2),
           CAST(unixepoch(completed_at,'subsec') * 1000 AS INTEGER), 1
    FROM (
      SELECT run_id, thread_id, status, completed_at
      FROM orchestration_v2_projection_runs ORDER BY rowid DESC LIMIT 500
    )
    WHERE status IN ('failed','completed','interrupted','cancelled') AND unixepoch(completed_at) IS NOT NULL
  `;
});
