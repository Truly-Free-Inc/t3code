import { activityRead, readAll, type PingInbox } from "@t3tools/contracts/pingInbox";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import { expect, it } from "vite-plus/test";
import { activityRows, importVisits, threadRows } from "./pingInbox.ts";

const groupId = "general";
const overview: TeamRelayChatOverview = {
  me: "me",
  people: [
    { pubkey: "laptop", sameAs: "me", displayName: "Me" },
    { pubkey: "bot", displayName: "Build", bot: true },
  ],
  channels: [
    {
      groupId,
      name: groupId,
      kind: "public",
      member: true,
      members: ["me", "bot"],
      lastActivityAt: 4,
    },
  ],
  confidentialMode: true,
  confidentialPeers: [],
};
const root = { id: "a".repeat(64), author: "me", groupId, text: "root", at: 1000 };
const reply = { ...root, id: "b".repeat(64), author: "bot", at: 2000 };
const inbox: PingInbox = {
  me: "me",
  activity: [{ ...reply, kind: "mention", inThread: true }],
  threads: [
    { ...root, replies: [reply, { ...reply, id: "c", author: "laptop", at: 5000 }] },
    { ...root, id: "d", replies: [{ ...reply, id: "e", at: 3000 }] },
  ],
};

it("keeps an explicit unfollow through session import and excludes this person's other keys from unread replies", () => {
  const id = groupId + ":" + root.id;
  const visits = [
    { key: "g:general", rootId: root.id },
    { key: "c:peer", rootId: reply.id },
  ];
  const held = { id, value: { follow: false }, updatedAt: 1 };
  expect(importVisits(visits, { [id]: held })).toEqual([]);
  expect(importVisits(visits, {})).toEqual([
    { id, value: { follow: true }, expectedUpdatedAt: null },
  ]);
  expect(threadRows(inbox, overview, { [id]: held })).toHaveLength(1);
  const rows = threadRows(inbox, overview, {
    [id]: { ...held, value: { follow: true, readAt: 2000 } },
  });
  expect(rows.map((r) => r.unread.map((m) => m.id))).toEqual([["e"], []]);
});

it("applies read overrides across filters and keeps confidential and completed reminders out", () => {
  const due = { state: "in_progress" as const, remindAt: 3000, createdAt: 2000 };
  const later = {
    task: { id: "task", value: due, updatedAt: 3000 },
    private: { id: "private", value: { ...due, conversationKey: "c:peer" }, updatedAt: 3000 },
    done: { id: "done", value: { ...due, state: "done" as const }, updatedAt: 3000 },
  };
  const rows = activityRows(inbox, overview, "all", later, 3000);
  expect(rows.map((r) => r.kind)).toEqual(["reminder", "mention"]);
  expect(activityRows(inbox, overview, "all", later, 2999)).toEqual(inbox.activity);
  for (const filter of ["apps", "mentions", "threads"] as const)
    expect(activityRows(inbox, overview, filter, later, 3000)).toEqual(inbox.activity);
  const prefs = { id: "prefs" as const, value: { readAt: 3000 }, updatedAt: 3000 };
  const entries = { prefs, [reply.id]: { id: reply.id, value: { read: false }, updatedAt: 4000 } };
  expect(activityRead(entries, rows[0]!)).toBe(true);
  expect(activityRead(entries, reply)).toBe(false);
  expect(readAll(entries, 5000).changes).toEqual([
    { id: "prefs", value: { readAt: 5000 } },
    { id: reply.id, value: null },
  ]);
});
