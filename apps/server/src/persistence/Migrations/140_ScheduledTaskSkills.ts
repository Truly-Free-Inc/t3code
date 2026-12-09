import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The bot skills a routine's runs load; null loads all of them.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN skills_json TEXT`;
});
