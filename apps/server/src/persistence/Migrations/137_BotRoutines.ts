import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A task a bot owns is one of its routines.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN bot_id TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN time_zone TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN expires_at TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN runs_remaining INTEGER`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN model_override_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN cost_cap_usd REAL`;
  yield* sql`CREATE INDEX scheduled_tasks_bot_idx ON scheduled_tasks(bot_id) WHERE bot_id IS NOT NULL`;
});
