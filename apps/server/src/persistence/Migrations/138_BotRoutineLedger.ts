import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per routine run, keyed by the message the run sent. Never holds message text.
  yield* sql`
    CREATE TABLE routine_run (
      message_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      asker TEXT NOT NULL,
      thread_id TEXT,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      cost_usd REAL NOT NULL DEFAULT 0,
      cost_priced INTEGER NOT NULL DEFAULT 1,
      error TEXT,
      failure_kind TEXT
    )
  `;
  yield* sql`CREATE INDEX routine_run_task_idx ON routine_run(task_id, started_at)`;
  yield* sql`CREATE INDEX routine_run_bot_idx ON routine_run(bot_id, started_at)`;
  yield* sql`CREATE INDEX routine_run_owner_idx ON routine_run(owner, started_at)`;
  yield* sql`CREATE INDEX routine_run_thread_idx ON routine_run(thread_id) WHERE status = 'running'`;
  yield* sql`
    CREATE TABLE bot_routine_limits (
      bot_id TEXT PRIMARY KEY,
      daily_budget_usd REAL,
      run_cost_cap_usd REAL,
      routine_cap_override INTEGER,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE owner_routine_limits (
      owner TEXT PRIMARY KEY,
      daily_budget_usd REAL,
      updated_at TEXT NOT NULL
    )
  `;
  // Every pause of a routine or bot, and who lifted it. The open one has cleared_at NULL.
  yield* sql`
    CREATE TABLE routine_pause (
      pause_id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      by_kind TEXT NOT NULL,
      by_ref TEXT,
      reason TEXT NOT NULL,
      detail TEXT,
      at TEXT NOT NULL,
      until TEXT,
      cleared_at TEXT
    )
  `;
  yield* sql`CREATE INDEX routine_pause_subject_idx ON routine_pause(subject_kind, subject_id, pause_id)`;
  yield* sql`
    CREATE TABLE routine_memory (
      bot_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      text TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, task_id)
    )
  `;
  yield* sql`
    CREATE TABLE routine_alert (
      alert_id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id TEXT NOT NULL,
      task_id TEXT,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      at TEXT NOT NULL,
      ref TEXT
    )
  `;
  yield* sql`CREATE INDEX routine_alert_bot_idx ON routine_alert(bot_id, alert_id)`;
  yield* sql`CREATE UNIQUE INDEX routine_alert_ref_idx ON routine_alert(ref) WHERE ref IS NOT NULL`;
});
