import { describe, expect, it } from "@effect/vitest";

import { matchGmail, matchSlack, type SlackMessageEvent } from "./eventMatch.ts";

const message: SlackMessageEvent = {
  channel: "C1",
  user: "U1",
  text: "Please deploy PROD now",
  ts: "1.1",
  mentionsBot: false,
  fromSelf: false,
  fromBot: false,
};

describe("Slack and mail routine filters", () => {
  it("matches a Slack message by channel, keyword and regex", () => {
    const routine = { type: "slack_message" as const, botId: "b" as never, channel: "C1" };
    expect(matchSlack(routine, message)).toBe(true);
    expect(matchSlack({ ...routine, keyword: "deploy prod" }, message)).toBe(true);
    expect(matchSlack({ ...routine, keyword: "rollback" }, message)).toBe(false);
    expect(matchSlack({ ...routine, regex: "deploy (prod|stage)" }, message)).toBe(true);
    expect(matchSlack({ ...routine, channel: "C2" }, message)).toBe(false);
  });

  it("matches a Slack mention only when the bot is mentioned", () => {
    const routine = { type: "slack_mention" as const, botId: "b" as never };
    expect(matchSlack(routine, message)).toBe(false);
    expect(matchSlack(routine, { ...message, mentionsBot: true })).toBe(true);
    expect(matchSlack({ ...routine, channel: "C9" }, { ...message, mentionsBot: true })).toBe(
      false,
    );
  });

  it("matches mail by sender and subject", () => {
    const routine = { type: "gmail_received" as const, botId: "b" as never };
    const mail = { from: "Ada <ada@acme.com>", subject: "Invoice 42", snippet: "" };
    expect(matchGmail({ ...routine, from: "ACME.com" }, mail)).toBe(true);
    expect(matchGmail({ ...routine, subjectContains: "invoice" }, mail)).toBe(true);
    expect(matchGmail({ ...routine, from: "other.com" }, mail)).toBe(false);
  });
});
