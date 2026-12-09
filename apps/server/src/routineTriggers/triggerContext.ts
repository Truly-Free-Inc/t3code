import * as Schema from "effect/Schema";

/**
 * What triggered one routine run, kept so the host can aim the run's typed outputs: the Slack
 * thread or PR to answer, and how many bot-to-bot hops led here. Never message text.
 */
export const RoutineTriggerContext = Schema.Struct({
  slack: Schema.optionalKey(
    Schema.Struct({
      botId: Schema.String,
      channel: Schema.String,
      threadTs: Schema.optionalKey(Schema.String),
    }),
  ),
  github: Schema.optionalKey(
    Schema.Struct({
      repo: Schema.optionalKey(Schema.String),
      pr: Schema.optionalKey(Schema.Number),
    }),
  ),
  hops: Schema.Number,
});
export type RoutineTriggerContext = typeof RoutineTriggerContext.Type;

export const RoutineTriggerContextJson = Schema.fromJsonString(RoutineTriggerContext);
