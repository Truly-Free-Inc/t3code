import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A bot's TruSphere MCP gateway enrollment. Never holds the client secret: that goes to the
  // secret store under the bot's gateway secret name.
  yield* sql`
    CREATE TABLE bot_trusphere_gateway (
      bot_id TEXT PRIMARY KEY,
      base_url TEXT NOT NULL,
      client_id TEXT NOT NULL,
      mcp_url TEXT NOT NULL,
      token_url TEXT NOT NULL,
      owner_email TEXT,
      provisioned_at TEXT NOT NULL
    )
  `;
});
