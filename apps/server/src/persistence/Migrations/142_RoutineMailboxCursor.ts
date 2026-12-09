import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Where each bot's mailbox was last read (a Gmail history id), so a restart misses no mail.
  yield* sql`
    CREATE TABLE routine_mailbox_cursor (
      bot_id TEXT PRIMARY KEY,
      cursor TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
