import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Beside scheduled_tasks so saves and run transitions there never touch it.
  yield* sql`
    CREATE TABLE scheduled_task_outputs (
      task_id TEXT PRIMARY KEY,
      outputs_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  // What triggered one run: the Slack thread, PR and bot hops its outputs answer.
  yield* sql`
    CREATE TABLE routine_trigger_context (
      run_key TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      context_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX routine_trigger_context_created_idx ON routine_trigger_context(created_at)`;
  // One row per output per run: the once-only marker and its outcome.
  yield* sql`
    CREATE TABLE routine_output_delivery (
      message_id TEXT NOT NULL,
      output_index INTEGER NOT NULL,
      task_id TEXT NOT NULL,
      output_type TEXT NOT NULL,
      outcome TEXT NOT NULL,
      error TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (message_id, output_index)
    )
  `;
  // Events a routine did not run for, with why (loop_guard, filtered); never message text.
  yield* sql`
    CREATE TABLE routine_trigger_skip (
      skip_id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      task_id TEXT NOT NULL,
      bot_id TEXT,
      trigger_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      detail TEXT
    )
  `;
  yield* sql`CREATE INDEX routine_trigger_skip_task_idx ON routine_trigger_skip(task_id, skip_id)`;
});
