import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_skill_version (
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      description TEXT NOT NULL,
      body TEXT NOT NULL,
      files_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      PRIMARY KEY (bot_id, name, version)
    )
  `;
  // The version each skill runs; null until one is accepted, and again after the owner removes it.
  yield* sql`
    CREATE TABLE bot_skill (
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      accepted_version INTEGER,
      PRIMARY KEY (bot_id, name)
    )
  `;
  yield* sql`
    CREATE TABLE bot_behaviour (
      bot_id TEXT PRIMARY KEY,
      behaviours_json TEXT NOT NULL,
      last_proactive_at TEXT
    )
  `;
  // People a bot has talked with, for its intro and inactivity check-in. No message text.
  yield* sql`
    CREATE TABLE bot_contact (
      bot_id TEXT NOT NULL,
      asker_ref TEXT NOT NULL,
      asker_json TEXT NOT NULL,
      channel TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_check_in_at TEXT,
      PRIMARY KEY (bot_id, asker_ref)
    )
  `;
});
