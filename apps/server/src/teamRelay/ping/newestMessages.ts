import * as Effect from "effect/Effect";

import { KIND, tagValue, type NostrEvent } from "../nostr.ts";
import type { RelayConnection } from "../relayConnection.ts";

/** The relay's own limit on filters in one request. */
const FILTERS_PER_REQUEST = 10;

/** Each channel's newest message up to `until`; a channel without one is left out. */
export const newestMessages = Effect.fn("TeamRelayChat.newestMessages")(function* (
  connection: Pick<RelayConnection, "query">,
  groupIds: ReadonlyArray<string>,
  until: number,
) {
  const newest = new Map<string, NostrEvent>();
  for (let start = 0; start < groupIds.length; start += FILTERS_PER_REQUEST) {
    const filters = groupIds
      .slice(start, start + FILTERS_PER_REQUEST)
      .map((groupId) => ({ kinds: [KIND.chat], "#h": [groupId], until, limit: 1 }));
    for (const event of yield* connection.query(filters)) {
      const groupId = tagValue(event, "h");
      const held = groupId === undefined ? undefined : newest.get(groupId);
      if (groupId !== undefined && (!held || event.created_at > held.created_at))
        newest.set(groupId, event);
    }
  }
  return newest;
});
