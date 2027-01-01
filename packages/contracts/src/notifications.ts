import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

export const NotificationItem = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  threadId: Schema.NullOr(ThreadId),
  project: Schema.String,
  title: Schema.String,
  kind: Schema.String,
  target: Schema.NullOr(Schema.String),
  pending: Schema.Boolean,
  read: Schema.Boolean,
});
export type NotificationItem = typeof NotificationItem.Type;
const Key = Schema.String.check(Schema.isMaxLength(512));
export const NotificationUpdate = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["read", "clear", "dismiss"]),
    ids: Schema.Array(Key).check(Schema.isMaxLength(500)),
  }),
  Schema.Struct({
    action: Schema.Literal("record"),
    kind: Schema.Literals(["Ping", "Huddle", "Review", "Update", "Tandem"]),
    id: Key,
    title: Key,
    target: Key,
    at: Schema.Number,
  }),
]);
export type NotificationUpdate = typeof NotificationUpdate.Type;
export class NotificationError extends Schema.TaggedError<NotificationError>()(
  "NotificationError",
  { message: Schema.String },
) {}
