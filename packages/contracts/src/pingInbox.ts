import { pingStateValue, type PingStateEntries, type PingStateUpdate } from "./pingState.ts";
import * as Schema from "effect/Schema";

export const PingInboxInput = Schema.Struct({ view: Schema.Literals(["activity", "threads"]) });
export type PingInboxInput = typeof PingInboxInput.Type;

/** An excerpt only. Opening it fetches the current message through chat. Times are epoch ms. */
const Message = Schema.Struct({
  id: Schema.String,
  groupId: Schema.String,
  author: Schema.String,
  text: Schema.String,
  at: Schema.Number,
});

export const PingInbox = Schema.Struct({
  me: Schema.String,
  activity: Schema.Array(
    Schema.Struct({
      ...Message.fields,
      kind: Schema.Literals(["mention", "reaction", "reply", "invite"]),
      target: Schema.optionalKey(Schema.String),
      reaction: Schema.optionalKey(Schema.String),
      inThread: Schema.Boolean,
    }),
  ),
  threads: Schema.Array(
    Schema.Struct({
      ...Message.fields,
      replies: Schema.Array(Message),
    }),
  ),
});
export type PingInbox = typeof PingInbox.Type;
export type PingInboxEvent = PingInbox["activity"][number];
export type PingInboxThread = PingInbox["threads"][number];

export function activityRead(
  entries: PingStateEntries<"activity">,
  item: { id: string; at: number },
) {
  return (
    pingStateValue(entries, item.id)?.read ??
    item.at <= (pingStateValue(entries, "prefs")?.readAt ?? -1)
  );
}

export function readAll(entries: PingStateEntries<"activity">, now: number): PingStateUpdate {
  return {
    doc: "activity",
    changes: [
      {
        id: "prefs",
        value: { readAt: Math.max(now, pingStateValue(entries, "prefs")?.readAt ?? 0) },
      },
      ...Object.values(entries)
        .filter((entry) => entry.value && "read" in entry.value && !entry.value.read)
        .map(({ id }) => ({ id, value: null })),
    ],
  };
}
