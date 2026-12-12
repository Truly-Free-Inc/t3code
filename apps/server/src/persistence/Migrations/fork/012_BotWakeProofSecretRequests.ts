import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The asker's signed message that woke the turn, forwarded to the gateway as its proof.
  yield* sql`ALTER TABLE bot_turn ADD COLUMN wake_proof TEXT`;
  // Server-issued asks for one bot credential. Never holds the value: that goes to the secret store.
  yield* sql`
    CREATE TABLE bot_secret_request (
      request_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      actor_person_id TEXT NOT NULL,
      key_name TEXT NOT NULL,
      service_title TEXT NOT NULL,
      approved_host TEXT NOT NULL,
      single_use INTEGER NOT NULL,
      state TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      answered_at TEXT
    )
  `;
  yield* sql`CREATE INDEX bot_secret_request_bot_idx ON bot_secret_request(bot_id, state)`;
});
