import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The gateway's settings; its client secret lives in the server's secret store.
  yield* sql`ALTER TABLE bot ADD COLUMN gateway_json TEXT`;
});
