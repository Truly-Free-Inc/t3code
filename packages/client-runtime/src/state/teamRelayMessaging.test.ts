import type {
  TeamRelayChatChannel,
  TeamRelayChatMessage,
  TeamRelayChatOverview,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  channelTimeline,
  completeMention,
  draftMentions,
  markUnreadAction,
  mentionQuery,
  mergeConversation,
  messagingPushPath,
  messagingSections,
  parseConversationKey,
  pushDeviceRegistration,
  reactionToggleAction,
  readCursorAction,
  threadTimeline,
} from "./teamRelayMessaging.ts";

const key = (char: string) => char.repeat(64);
const ME = key("a");
const ANN = key("b");
const BOT = key("c");

function message(
  id: string,
  createdAt: number,
  extra: Partial<TeamRelayChatMessage> = {},
): TeamRelayChatMessage {
  return {
    id,
    author: ANN,
    createdAt,
    content: `m${createdAt}`,
    edited: false,
    attachments: [],
    ...extra,
  };
}

function channel(extra: Partial<TeamRelayChatChannel> & { groupId: string }): TeamRelayChatChannel {
  return {
    name: extra.groupId,
    kind: "public",
    member: true,
    members: [ME, ANN],
    lastActivityAt: 0,
    ...extra,
  };
}

const overview: TeamRelayChatOverview = {
  me: ME,
  confidentialMode: true,
  channels: [
    channel({ groupId: "general", lastActivityAt: 10, unreadCount: 2, mentionCount: 1 }),
    channel({ groupId: "random", lastActivityAt: 20 }),
    channel({ groupId: "dm1", kind: "dm", lastActivityAt: 5 }),
  ],
  confidentialPeers: [],
  people: [
    { pubkey: ME, displayName: "Me" },
    { pubkey: ANN, displayName: "Ann Lee" },
    { pubkey: BOT, displayName: "Ann", bot: true },
  ],
};

describe("messagingSections", () => {
  it("groups by kind, newest first, names DMs by the other people, and drops empty sections", () => {
    const sections = messagingSections(overview, { "g:general": 30 });
    expect(sections.map((section) => section.id)).toEqual(["channels", "dms"]);
    expect(sections[0]?.rows.map((row) => row.key)).toEqual(["g:general", "g:random"]);
    expect(sections[0]?.rows[0]).toMatchObject({ unreadCount: 2, mentionCount: 1 });
    expect(sections[1]?.rows[0]?.title).toBe("Ann Lee");
  });
});

describe("conversation timeline", () => {
  const root = message(key("1"), 1, { replyCount: 2 });
  const reply = message(key("2"), 2, { rootId: root.id });
  const echoed = message(key("3"), 3, { rootId: root.id, alsoToChannel: true });
  const items = mergeConversation(
    [{ messages: [root, reply, echoed], activity: [], hasMore: false }],
    {
      messages: [{ ...root, content: "edited", edited: true }],
      deleted: new Set(),
      activity: [],
      pings: {},
    },
  );

  it("keeps thread replies out of the channel unless also sent there, and the live edit wins", () => {
    const shown = channelTimeline(items).flatMap((item) =>
      item.kind === "message" ? [item.message] : [],
    );
    expect(shown.map((entry) => entry.id)).toEqual([root.id, echoed.id]);
    expect(shown[0]?.content).toBe("edited");
  });

  it("shows a thread as its first message and every reply", () => {
    expect(threadTimeline(items, root.id).map((entry) => entry.id)).toEqual([
      root.id,
      reply.id,
      echoed.id,
    ]);
  });

  it("hides a deleted message", () => {
    const hidden = mergeConversation([{ messages: [root, reply], activity: [], hasMore: false }], {
      messages: [],
      deleted: new Set([reply.id]),
      activity: [],
      pings: {},
    });
    expect(hidden.map((item) => item.id)).toEqual([root.id]);
  });
});

describe("reactionToggleAction", () => {
  it("adds a reaction, or takes back this person's own", () => {
    const target = message(key("1"), 1, {
      reactions: [{ emoji: "👍", count: 1, myEventId: key("9") }],
    });
    expect(
      reactionToggleAction({
        groupId: "general",
        message: target,
        emoji: "🎉",
        clientOperationId: "op123456",
      }),
    ).toMatchObject({ _tag: "react", eventId: target.id, author: ANN, emoji: "🎉" });
    expect(
      reactionToggleAction({
        groupId: "general",
        message: target,
        emoji: "👍",
        clientOperationId: "op123456",
      }),
    ).toEqual({
      _tag: "delete",
      groupId: "general",
      eventId: key("9"),
      clientOperationId: "op123456",
    });
  });
});

describe("mentions", () => {
  it("prefers the longest display name and needs a word boundary", () => {
    expect(draftMentions("hi @Ann Lee!", overview)).toEqual([ANN]);
    expect(draftMentions("ask @ann, please", overview)).toEqual([BOT]);
    expect(draftMentions("@Annex", overview)).toEqual([]);
    expect(draftMentions("me@ann.example", overview)).toEqual([]);
    expect(
      draftMentions("@here @channel", {
        me: ME,
        people: [
          { pubkey: BOT, displayName: "Here", bot: true },
          { pubkey: ANN, displayName: "Channel" },
        ],
      }),
    ).toEqual([]);
  });

  it("finds and completes the open @ token", () => {
    expect(mentionQuery("hey @An")).toBe("An");
    expect(mentionQuery("mail me@host")).toBeNull();
    expect(completeMention("hey @An", "Ann Lee")).toBe("hey @Ann Lee ");
  });
});

describe("read state", () => {
  const conversation = { _tag: "group" as const, groupId: "general" };
  const items = mergeConversation(
    [
      {
        messages: [message(key("1"), 1), message(key("2"), 2, { author: ME })],
        activity: [],
        hasMore: false,
      },
    ],
    null,
  );

  it("moves the cursor forward to the newest message from someone else", () => {
    expect(
      readCursorAction({ conversation, items, me: ME, channel: channel({ groupId: "general" }) }),
    ).toEqual({
      _tag: "setReadCursor",
      conversation,
      cursor: { eventId: key("1"), at: 1 },
    });
    expect(
      readCursorAction({
        conversation,
        items,
        me: ME,
        channel: channel({ groupId: "general", readCursor: { eventId: key("1"), at: 1 } }),
      }),
    ).toBeNull();
  });

  it("leaves a manual unread mark alone", () => {
    expect(
      readCursorAction({
        conversation,
        items,
        me: ME,
        channel: channel({ groupId: "general", manualUnreadAfterEventId: key("1") }),
      }),
    ).toBeNull();
  });

  it("marks unread from a message by moving the cursor before it", () => {
    expect(markUnreadAction({ conversation, items, messageId: key("2") })).toMatchObject({
      cursor: { eventId: key("1"), at: 1 },
    });
    expect(markUnreadAction({ conversation, items, messageId: key("1") })).toMatchObject({
      cursor: null,
    });
  });
});

describe("push", () => {
  it("routes opaque push data to a conversation and rejects anything else", () => {
    expect(parseConversationKey("g:general")).toEqual({ _tag: "group", groupId: "general" });
    expect(
      messagingPushPath({ environmentId: "env-1", conversationKey: "g:general", rootId: key("1") }),
    ).toBe(`/messaging/env-1/g%3Ageneral?thread=${key("1")}`);
    expect(messagingPushPath({ environmentId: "env-1", conversationKey: "x:nope" })).toBeNull();
    expect(messagingPushPath("nope")).toBeNull();
  });

  it("registers new devices with generic previews", () => {
    expect(
      pushDeviceRegistration({
        platform: "apns",
        token: "tok",
        deviceId: "dev",
        relayUrl: "wss://relay",
        pubkey: ME,
        timeZone: "America/Denver",
      }).preferences,
    ).toEqual({
      previewMode: "generic",
      dnd: { enabled: false, start: "22:00", end: "07:00", tz: "America/Denver" },
      keywords: [],
    });
  });
});
