import { describe, it, expect } from "vite-plus/test";
import {
  phoneDraftValue,
  phoneLaterImport,
  phoneDraftImport,
  phoneReminderAlerts,
  phoneAlarmPlan,
} from "./pingMobileMessages.ts";
import { EMPTY_MESSAGING_PREFS } from "./teamRelayMessagingActions.ts";
const message = {
  conversationKey: "g:work",
  messageId: "m",
  excerpt: "review",
  author: "Sue",
  savedAt: 2,
};
const device = {
  ...EMPTY_MESSAGING_PREFS,
  savedMessages: [message, { ...message, messageId: "other", conversationKey: "g:other" }],
  reminders: [{ ...message, remindAt: 20 }],
};
describe("phone Ping imports", () => {
  it("imports a saved reminder once, without overwriting a deletion or changing the phone file", () => {
    const before = structuredClone(device);
    const keys = new Set(["g:work"]);
    expect(phoneLaterImport(device, keys, {}, 10).input).toMatchObject({
      import: true,
      changes: [{ id: "m", value: { createdAt: 2, remindAt: 20, text: "review" } }],
    });
    expect(
      phoneLaterImport(device, keys, { m: { id: "m", value: null, updatedAt: 4 } }, 10).input
        .changes,
    ).toEqual([]);
    expect(device).toEqual(before);
  });
  it("keeps confidential drafts off the wire and skips existing thread drafts", () => {
    const draft = { text: "hi", picked: [], attachments: [] };
    expect(
      phoneDraftImport(
        [
          ["c:person", draft],
          ["g:work/root", draft],
          ["g:work", draft],
        ],
        { "g:work:root": { id: "g:work:root", updatedAt: 2, value: null } },
        10,
      ).input,
    ).toMatchObject({ import: true, changes: [{ id: "g:work" }] });
  });
});

it("distinguishes a loaded empty draft document from one still loading", () => {
  expect(phoneDraftValue(undefined)).toBeUndefined();
  expect(phoneDraftValue(null)).toBeNull();
  expect(phoneDraftValue({ id: "g:work", updatedAt: 5, value: null })).toBeNull();
});

const workKeys = new Set(["g:work"]);
const existing = {
  m: {
    id: "m",
    updatedAt: 5,
    value: {
      conversationKey: "g:work",
      eventId: "m",
      text: "saved",
      createdAt: 1,
      state: "in_progress" as const,
    },
  },
};
it("adds an alarm to a previously synced save without replacing the saved text", () => {
  const result = phoneLaterImport(device, workKeys, existing, 10);
  expect(result).toMatchObject({
    reminders: {
      doc: "later",
      changes: [{ id: "m", expectedUpdatedAt: 5, value: { text: "saved", remindAt: 20 } }],
    },
  });
});
it("keeps a conflicting phone draft visible", () => {
  const local = { text: "unsent", attachments: [], picked: [] };
  const result = phoneDraftImport(
    [["g:work", local]],
    {
      "g:work": {
        id: "g:work",
        value: { text: "remote", attachments: [], updatedAt: 2 },
        updatedAt: 2,
      },
    },
    10,
  );
  expect(result).toMatchObject({ conflicts: [{ id: "g:work", value: { text: "unsent" } }] });
});
it("queues the soonest future alarm while offline, skipping past and confidential reminders", () => {
  const due = (id: string, at: number, key = "g:work") => ({
    id,
    updatedAt: 1,
    value: { ...existing.m.value, conversationKey: key, remindAt: at },
  });
  const alarms = phoneReminderAlerts(
    { a: due("a", 17), b: due("b", 15), c: due("c", 8), d: due("d", 12, "c:peer") },
    10,
  );
  expect(alarms.map((a) => a.id)).toEqual(["b", "a"]);
});

it("protects unrelated alarms, cancels changed imports and restores them on switch-off", () => {
  const alarm = "messaging-reminder:m";
  const pending = new Set([alarm, "ping-later:other:m:20"]);
  const removed = { m: { id: "m", updatedAt: 3, value: null } };
  const imported = new Map([["m", 20]]);
  expect(phoneAlarmPlan("me", removed, device, new Map(), pending, 10, 64).cancel).toEqual([
    "ping-later:other:m:20",
  ]);
  expect(phoneAlarmPlan("me", removed, device, imported, pending, 10, 64).cancel).toContain(alarm);
  expect(phoneAlarmPlan("me", "off", device, imported, new Set(), 10, 64).schedule).toMatchObject([
    { identifier: alarm, at: 20 },
  ]);
});
it("counts unrelated pending notifications and leaves the nearest alarm in place over a reconnect", () => {
  const due = (id: string, at: number) => ({
    id,
    updatedAt: 1,
    value: { ...existing.m.value, remindAt: at },
  });
  const entries = { later: due("later", 40), first: due("first", 25) };
  const pending = new Set(["other", "ping-later:me:first:25"]);
  const plan = (items: typeof entries | null) =>
    phoneAlarmPlan("me", items, device, new Map(), pending, 10, 2);
  expect(plan(entries)).toEqual({ cancel: [], schedule: [] });
  expect(plan(null)).toEqual({ cancel: [], schedule: [] });
  pending.delete("other");
  expect(plan(entries).schedule).toMatchObject([{ id: "later" }]);
});
