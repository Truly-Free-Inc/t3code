import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { TeamRelayResolvedKey } from "./teamRelay.ts";
import {
  TeamRelayChatAction,
  TeamRelayChatActionResult,
  TeamRelayChatChannel,
  TeamRelayChatMessage,
} from "./teamRelayChat.ts";

const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const ROOT = "1".repeat(64);
const PARENT = "2".repeat(64);

const message = {
  id: ROOT,
  author: ALICE,
  createdAt: 1_765_000_000,
  content: "hi @bob",
  edited: false,
  attachments: [],
};

const decodeMessage = Schema.decodeSync(TeamRelayChatMessage);
const decodeAction = Schema.decodeUnknownSync(TeamRelayChatAction);

const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
};

describe("Team Relay chat protocol", () => {
  it.each([
    [
      "thread reply",
      {
        _tag: "post",
        groupId: "general",
        content: "yes",
        rootId: ROOT,
        replyTo: PARENT,
        alsoToChannel: true,
        mentions: [BOB],
      },
    ],
    ["reaction", { _tag: "react", groupId: "general", eventId: ROOT, author: ALICE, emoji: "👍" }],
    ["put-user", { _tag: "putUser", groupId: "general", people: [BOB], role: "admin" }],
    ["remove-user", { _tag: "removeUser", groupId: "general", pubkey: BOB }],
    [
      "edit-metadata",
      { _tag: "editMetadata", groupId: "general", name: "General", about: "Say hi" },
    ],
    [
      "read cursor",
      {
        _tag: "setReadCursor",
        conversation: { _tag: "confidential", peer: BOB },
        cursor: { eventId: ROOT, at: 1 },
      },
    ],
    [
      "cleared read cursor",
      {
        _tag: "setReadCursor",
        conversation: { _tag: "confidential", peer: BOB },
        cursor: null,
      },
    ],
    [
      "search",
      {
        _tag: "search",
        search: {
          query: "deploy",
          groupIds: ["general"],
          authors: [ALICE],
          since: 1,
          until: 2,
          limit: 20,
        },
      },
    ],
  ])("round-trips a %s action", (_name, action) => {
    roundTrips(TeamRelayChatAction, action);
  });

  it("round-trips a threaded, mentioned, reacted message and its search hit", () => {
    const threaded = {
      ...message,
      rootId: ROOT,
      replyTo: PARENT,
      alsoToChannel: false,
      replyCount: 0,
      mentions: [BOB],
      reactions: [{ emoji: "👍", count: 2, myEventId: PARENT }],
    };
    roundTrips(TeamRelayChatMessage, threaded);
    roundTrips(TeamRelayChatActionResult, { found: [{ groupId: "general", message: threaded }] });
  });

  it("round-trips a channel's topic and unread state", () => {
    roundTrips(TeamRelayChatChannel, {
      groupId: "general",
      name: "General",
      kind: "public",
      member: true,
      members: [ALICE],
      lastActivityAt: 2,
      about: "Say hi",
      readCursor: { eventId: ROOT, at: 1 },
      unreadCount: 3,
      mentionCount: 1,
    });
  });

  it("still decodes what older servers send", () => {
    expect(decodeMessage(message)).toEqual(message);
    expect(
      decodeAction({
        _tag: "post",
        groupId: "general",
        content: "x",
      }),
    ).toEqual({ _tag: "post", groupId: "general", content: "x" });
  });

  it("refuses a put-user naming nobody", () => {
    expect(() =>
      decodeAction({
        _tag: "putUser",
        groupId: "general",
        people: [],
      }),
    ).toThrow();
  });

  it("carries the asker's email from resolvekey, and decodes a relay that omits it", () => {
    const resolved = {
      personId: "p1",
      displayName: "Ann",
      pubkeys: [ALICE],
      email: "ann@example.com",
    };
    roundTrips(TeamRelayResolvedKey, resolved);
    const { email: _email, ...withoutEmail } = resolved;
    roundTrips(TeamRelayResolvedKey, withoutEmail);
  });
});
