import { describe, expect, it } from "vite-plus/test";

import { conversationBadge } from "./teamRelayConversationList.logic";

describe("conversationBadge (Slack's unread convention)", () => {
  it("shows an unread channel by bold text alone, with no count", () => {
    expect(conversationBadge({ count: 27, mentions: 0, dot: false }, false)).toEqual({
      bold: true,
      pill: null,
    });
    expect(conversationBadge({ count: 0, mentions: 0, dot: true }, false)).toEqual({
      bold: true,
      pill: null,
    });
  });

  it("counts mentions, not messages, in a channel", () => {
    expect(conversationBadge({ count: 14, mentions: 2, dot: false }, false)).toEqual({
      bold: true,
      pill: { kind: "mention", value: 2 },
    });
  });

  it("counts every unread message in a DM or group DM", () => {
    expect(conversationBadge({ count: 2, mentions: 0, dot: false }, true)).toEqual({
      bold: true,
      pill: { kind: "direct", value: 2 },
    });
    expect(conversationBadge({ count: 3, mentions: 1, dot: false }, true)).toEqual({
      bold: true,
      pill: { kind: "mention", value: 1 },
    });
  });

  it("leaves a DM with only a ping bold, since there is no count to show", () => {
    expect(conversationBadge({ count: 0, mentions: 0, dot: true }, true)).toEqual({
      bold: true,
      pill: null,
    });
  });

  it("shows nothing when everything is read", () => {
    expect(conversationBadge({ count: 0, mentions: 0, dot: false }, true)).toEqual({
      bold: false,
      pill: null,
    });
  });
});
