import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_seeded_default (
      key TEXT PRIMARY KEY,
      seeded_at TEXT NOT NULL
    )
  `;
});
