import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { TOOL_COUNT_FIELDS } from "../telemetry/eventProjection.ts";
import { BUBBLE_THREAD_IDS_SQL } from "./bubbleThreads.ts";
import { ACTIVE_RUN_STATUSES } from "./ThreadManagementService.ts";

const BubbleRow = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
});
const RunRow = Schema.Struct({
  threadId: ThreadId,
  provider: Schema.String,
  model: Schema.NullOr(Schema.String),
  status: OrchestrationV2RunStatus,
  requestedAt: Schema.String,
  completedAt: Schema.NullOr(Schema.String),
});
const ToolRow = Schema.Struct({
  threadId: ThreadId,
  type: Schema.Literals([
    "command_execution",
    "file_change",
    "file_search",
    "web_search",
    "subagent",
    "dynamic_tool",
  ]),
  toolName: Schema.NullOr(Schema.String),
  status: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  display: Schema.NullOr(Schema.Unknown),
  exitCode: Schema.NullOr(Schema.Unknown),
  /** Only of a failed call, to read its code from. It can quote the user, so it goes no further. */
  failure: Schema.NullOr(Schema.String),
});

const Texts = Schema.fromJsonString(Schema.Array(Schema.String));

export interface BubbleActivity {
  readonly threadId: ThreadId;
  readonly title: string;
  /** In order; at least one. */
  readonly runs: ReadonlyArray<typeof RunRow.Type>;
  readonly tools: ReadonlyArray<typeof ToolRow.Type>;
}

/**
 * The bubbles that worked since then, newest first, and when each of their turns and tool calls ran.
 * `known` adds threads that were bubbles once. What was said and what tools answered stays behind.
 */
export const readBubbleActivity = Effect.fn("bubbleActivity.read")(function* (input: {
  readonly since: string;
  readonly limit: number;
  readonly known: ReadonlyArray<ThreadId>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const bubbles = yield* SqlSchema.findAll({
    Request: Schema.Struct({
      since: Schema.String,
      limit: Schema.Int,
      known: Texts,
      active: Texts,
    }),
    Result: BubbleRow,
    execute: ({ since, limit, known, active }) => sql`
      SELECT thread.thread_id AS "threadId", thread.title AS title
      FROM orchestration_v2_projection_threads thread
      JOIN orchestration_v2_projection_runs run ON run.thread_id = thread.thread_id
      WHERE thread.thread_id IN (
        ${sql.literal(BUBBLE_THREAD_IDS_SQL)} UNION SELECT value FROM json_each(${known})
      )
      GROUP BY thread.thread_id
      HAVING MAX(COALESCE(run.completed_at, run.requested_at)) >= ${since}
        OR MAX(run.status IN (SELECT value FROM json_each(${active})))
      ORDER BY MIN(run.requested_at) DESC
      LIMIT ${limit}
    `,
  })({ since: input.since, limit: input.limit, known: input.known, active: ACTIVE_RUN_STATUSES });
  const ofThese = {
    Request: Schema.Struct({ threadIds: Texts, types: Texts }),
  };
  const these = {
    threadIds: bubbles.map(({ threadId }) => threadId),
    types: Object.keys(TOOL_COUNT_FIELDS),
  };
  const runs = yield* SqlSchema.findAll({
    ...ofThese,
    Result: RunRow,
    execute: ({ threadIds }) => sql`
      SELECT thread_id AS "threadId", provider,
        CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.modelSelection.model')
        END AS model,
        status, requested_at AS "requestedAt",
        completed_at AS "completedAt"
      FROM orchestration_v2_projection_runs
      WHERE thread_id IN (SELECT value FROM json_each(${threadIds}))
      ORDER BY thread_id, ordinal
    `,
  })(these);
  const tools = yield* SqlSchema.findAll({
    ...ofThese,
    Result: ToolRow,
    execute: ({ threadIds, types }) => sql`
      SELECT thread_id AS "threadId", type, status,
        json_extract(payload_json, '$.toolName') AS "toolName",
        json_extract(payload_json, '$.startedAt') AS "startedAt",
        json_extract(payload_json, '$.completedAt') AS "completedAt",
        json_extract(payload_json, '$.input.display') AS display,
        json_extract(payload_json, '$.exitCode') AS "exitCode",
        CASE WHEN status = 'failed'
          THEN substr(CAST(json_extract(payload_json, '$.output') AS TEXT), 1, 4000)
        END AS failure
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id IN (SELECT value FROM json_each(${threadIds}))
        AND type IN (SELECT value FROM json_each(${types}))
        AND json_valid(payload_json)
      ORDER BY thread_id, ordinal
    `,
  })(these);
  return bubbles.map(({ threadId, title }): BubbleActivity => ({
    threadId,
    title,
    runs: runs.filter((run) => run.threadId === threadId),
    tools: tools.filter((tool) => tool.threadId === threadId),
  }));
});
