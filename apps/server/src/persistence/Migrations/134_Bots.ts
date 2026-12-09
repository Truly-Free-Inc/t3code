import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot (
      bot_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      owner TEXT NOT NULL,
      instructions TEXT NOT NULL,
      rules_rev INTEGER NOT NULL,
      model_selection_json TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      project_id TEXT NOT NULL,
      workspace_strategy_json TEXT NOT NULL,
      tool_policy_json TEXT NOT NULL,
      wake_json TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE bot_conversation (
      bot_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      asker_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, channel, conversation_key)
    )
  `;
  yield* sql`CREATE UNIQUE INDEX bot_conversation_thread_idx ON bot_conversation(thread_id)`;
  // Who asked each turn: approvals in that turn belong to this asker alone.
  yield* sql`
    CREATE TABLE bot_turn (
      message_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      asker_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  // Never holds message text, arguments or results.
  yield* sql`
    CREATE TABLE bot_audit (
      audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      asker TEXT,
      channel TEXT,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      outcome TEXT NOT NULL,
      ref TEXT
    )
  `;
  yield* sql`CREATE INDEX bot_audit_bot_idx ON bot_audit(bot_id, audit_id)`;
  // A replayed event writes its row once.
  yield* sql`CREATE UNIQUE INDEX bot_audit_ref_idx ON bot_audit(bot_id, kind, ref) WHERE ref IS NOT NULL`;
});
