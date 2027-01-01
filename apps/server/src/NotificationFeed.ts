import {
  teamRelayConversationKey,
  type TeamRelayChatAction,
} from "@t3tools/contracts/teamRelayChat";
import {
  NotificationError,
  type NotificationItem,
  type NotificationUpdate,
} from "@t3tools/contracts/notifications";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

const failure = () => new NotificationError({ message: "Could not access notifications." });
export const makeNotificationFeed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const refresh = yield* SubscriptionRef.make(0);
  const list = sql<Omit<NotificationItem, "read" | "pending"> & { seen: number; pending: number }>`
 SELECT n.id,n.kind,n.target,n.at,n.pending,n.seen,t.thread_id AS threadId,
 coalesce(n.title,t.title,'') AS title,coalesce(p.title,'') AS project
 FROM notifications n LEFT JOIN orchestration_v2_projection_threads t ON n.thread_id=t.thread_id
 LEFT JOIN projection_projects p ON p.project_id=t.project_id
 WHERE n.dismissed=0 AND t.deleted_at IS NULL AND (t.thread_id IS NOT NULL OR n.title IS NOT NULL)
 ORDER BY n.at DESC,n.rowid DESC`.pipe(
    Effect.map((rows) =>
      rows.map(({ seen, pending, ...row }) => ({
        ...row,
        read: Boolean(seen),
        pending: Boolean(pending),
      })),
    ),
    Effect.mapError(failure),
  );
  const update = Effect.fn("NotificationFeed.update")(function* (input: NotificationUpdate) {
    if (input.action === "record") {
      yield* sql`INSERT INTO notifications(id,at,title,kind,target) VALUES(${input.kind + ":" + input.id},${input.at},${input.title},${input.kind},${input.target}) ON CONFLICT(id) DO NOTHING`;
    } else {
      const ids = sql.in("id", input.ids);
      if (input.action === "read")
        yield* sql`UPDATE notifications SET seen=1 WHERE seen=0 AND ${ids}`;
      else
        yield* sql`UPDATE notifications SET dismissed=1 WHERE ${ids} AND (${input.action}='dismiss' OR (seen=1 AND pending=0))`;
    }
    yield* SubscriptionRef.update(refresh, (n) => n + 1);
  }, Effect.mapError(failure));
  const onChatAction = Effect.fn("NotificationFeed.onChatAction")(
    function* (action: TeamRelayChatAction) {
      if (action._tag === "setReadCursor" && action.cursor)
        yield* sql`UPDATE notifications SET seen=1 WHERE seen=0 AND kind='Ping' AND target=${teamRelayConversationKey(action.conversation)} AND at<=${action.cursor.at * 1000}`;
      else if (action._tag === "markAllRead")
        yield* sql`UPDATE notifications SET seen=1 WHERE seen=0 AND kind='Ping'`;
      else return;
      yield* SubscriptionRef.update(refresh, (n) => n + 1);
    },
    (effect) => Effect.ignore(effect),
  );
  const onHuddle = (id: string) =>
    update({ action: "read", ids: ["Huddle:" + id] }).pipe(Effect.ignore);
  const badge = sql<{
    count: number;
  }>`SELECT count(*) AS count FROM notifications n LEFT JOIN orchestration_v2_projection_threads t ON n.thread_id=t.thread_id
 WHERE n.dismissed=0 AND (n.pending=1 OR n.seen=0) AND t.deleted_at IS NULL AND (t.thread_id IS NOT NULL OR n.title IS NOT NULL)`.pipe(
    Effect.map((rows) => ({ count: rows[0]?.count ?? 0, items: [] })),
    Effect.mapError(failure),
  );
  // Changes from other connections and background jobs only need a single integer read.
  const changes = ({ summary }: { summary: boolean }) =>
    SubscriptionRef.changes(refresh).pipe(
      Stream.merge(Stream.tick("3 seconds")),
      Stream.mapEffect(() =>
        sql<{ revision: number }>`SELECT revision FROM notification_revision`.pipe(
          Effect.map((rows) => rows[0]?.revision),
          Effect.mapError(failure),
        ),
      ),
      Stream.changes,
      Stream.mapEffect(() =>
        summary
          ? badge
          : list.pipe(
              Effect.map((items) => ({
                count: items.filter((item) => item.pending || !item.read).length,
                items,
              })),
            ),
      ),
    );
  return { list, update, changes, onChatAction, onHuddle };
});
