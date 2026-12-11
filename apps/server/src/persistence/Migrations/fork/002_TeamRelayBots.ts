import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A bot's key on the relay. The secret key stays in the secret store.
  yield* sql`
    CREATE TABLE team_relay_bot (
      bot_id TEXT PRIMARY KEY,
      pubkey TEXT NOT NULL UNIQUE,
      relay_url TEXT NOT NULL,
      state TEXT NOT NULL,
      profile_name TEXT,
      registered_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  // Where each bot conversation lives on the relay, and its bot thread there.
  yield* sql`
    CREATE TABLE team_relay_bot_thread (
      thread_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      conversation_group_id TEXT NOT NULL,
      root_id TEXT,
      bot_thread_group_id TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE team_relay_bot_share (
      thread_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      PRIMARY KEY (thread_id, person_id)
    )
  `;
  // The keys an asker's Yes/No buttons are for, as the relay last resolved them.
  yield* sql`
    CREATE TABLE team_relay_bot_asker (
      person_id TEXT PRIMARY KEY,
      pubkeys_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
