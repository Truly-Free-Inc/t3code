import { describe, it, expect } from "vite-plus/test";
import {
  phoneDraftValue,
  phoneCurrentDrafts,
  pendingPhoneDrafts,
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

it("keeps a phone conflict over a pending save and hides an offline discard", () => {
  const value = { text: "remote", attachments: [], updatedAt: 1 };
  const saved = { "g:work": { id: "g:work", value, updatedAt: 1 } };
  const pending = [
    { id: "g:work", value: null },
    { id: "g:other", value: { ...value, text: "pending" } },
  ];
  const conflict = { ...value, text: "mine", updatedAt: 3 };
  const held = new Map([["g:other", conflict]]);
  expect(phoneCurrentDrafts(saved, pending, held)).toEqual([{ id: "g:other", value: conflict }]);
  held.clear();
  expect(phoneCurrentDrafts(saved, pending, held)).toEqual([pending[1]]);
  expect(phoneCurrentDrafts(null, pending, held)).toEqual([pending[1]]);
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
const pendingAlarm = "ping-later:me:m:20";
const due = { m: { ...existing.m, value: { ...existing.m.value, remindAt: 20 } } };
it("keeps a pending OS alarm through a host claim and a late delivery", () => {
  for (const [now, entries] of [
    [19, { m: { ...due.m, value: { ...due.m.value, notifiedBy: "computer" } } }],
    [20, due],
    [21, due],
  ] as const) {
    expect(
      phoneAlarmPlan("me", entries, device, new Map(), new Set([pendingAlarm]), now, 64),
    ).toEqual({ schedule: [], cancel: [] });
  }
  expect(phoneAlarmPlan("me", due, device, new Map(), new Set(), 21, 64).schedule).toEqual([]);
});
it("keeps alarms when changing computers until the other computer knows that reminder", () => {
  const old = 'ping-later:["old","key"]:m:20';
  const next = '["new","second"]';
  for (const entries of [null, "off", {}, due] as const) {
    expect(phoneAlarmPlan(next, entries, device, new Map(), new Set([old]), 10, 64)).toEqual({
      schedule: [],
      cancel: [],
    });
  }
  const moved = { m: { ...due.m, value: { ...due.m.value, remindAt: 30 } } };
  expect(phoneAlarmPlan(next, moved, device, new Map(), new Set([old]), 10, 64)).toMatchObject({
    cancel: [old],
    schedule: [{ at: 30 }],
  });
  expect(
    phoneAlarmPlan('["old","other"]', null, device, new Map(), new Set([old]), 10, 64).cancel,
  ).toEqual([old]);
});
it("retains the first acknowledged import across a retry of the second batch", () => {
  const result = phoneLaterImport(device, workKeys, due, 10, new Map([["m", 20]]));
  expect(result.imported).toEqual([["m", 20]]);
  const changed = phoneLaterImport(device, workKeys, existing, 10, new Map(result.imported));
  expect(changed.reminders.changes).toEqual([]);
});
it("brings new local drafts over after sync is enabled a second time", () => {
  const local = { text: "second", attachments: [], picked: [] };
  const source = new Map([
    ["g:work", local],
    ["c:mine", local],
  ]);
  expect(pendingPhoneDrafts(source.entries(), true)).toEqual([["g:work", local]]);
  source.delete("g:work");
  expect(pendingPhoneDrafts(source.entries(), true)).toEqual([]);
});
it("holds reminders during Do Not Disturb and keeps alarms due after its end", () => {
  const plan = (quietUntil: number) =>
    phoneAlarmPlan("me", due, device, new Map(), new Set([pendingAlarm]), 10, 64, quietUntil);
  expect(plan(30)).toEqual({ cancel: [pendingAlarm], schedule: [] });
  expect(plan(15)).toEqual({ cancel: [], schedule: [] });
});

it("makes room for sooner reminders at the iOS limit without evicting due or claimed alarms", () => {
  const alarm = (at: number, claimed = false) => ({
    id: String(at),
    updatedAt: 1,
    value: { ...existing.m.value, remindAt: at, ...(claimed ? { notifiedBy: "computer" } : {}) },
  });
  const full = [
    alarm(10),
    alarm(2000, true),
    ...Array.from({ length: 62 }, (_, i) => alarm(1000 + i)),
  ];
  const pending = new Set(full.map(({ id }) => "ping-later:me:" + id + ":" + id));
  const items = [...full, alarm(50), alarm(60), alarm(3000)];
  const entries = Object.fromEntries(items.map((item) => [item.id, item]));
  const plan = () => phoneAlarmPlan("me", entries, device, new Map(), pending, 10, 64);
  const { cancel, schedule } = plan();
  expect(cancel).toEqual(["ping-later:me:1061:1061", "ping-later:me:1060:1060"]);
  expect(schedule.map(({ at }) => at)).toEqual([50, 60]);
  for (const id of cancel) pending.delete(id);
  for (const { identifier } of schedule) pending.add(identifier);
  expect(plan()).toEqual({ cancel: [], schedule: [] });
});

it("respects Do Not Disturb for a different computer's alarm even with Later off", () => {
  const old = 'ping-later:["old","key"]:m:20';
  for (const entries of ["off", null] as const) {
    expect(
      phoneAlarmPlan('["new","key"]', entries, device, new Map(), new Set([old]), 10, 64, 30),
    ).toEqual({ cancel: [old], schedule: [] });
  }
});
