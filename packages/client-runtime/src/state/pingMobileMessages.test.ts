import { describe, it, expect } from "vite-plus/test";
import {
  phoneDraftValue,
  phoneLaterImport,
  phoneDraftImport,
  phoneReminderAlerts,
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
    expect(phoneLaterImport(device, keys, {}, 10)).toMatchObject({
      import: true,
      changes: [{ id: "m", value: { createdAt: 2, remindAt: 20, text: "review" } }],
    });
    expect(
      phoneLaterImport(device, keys, { m: { id: "m", value: null, updatedAt: 4 } }, 10).changes,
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
      ),
    ).toMatchObject({ import: true, changes: [{ id: "g:work" }] });
  });
  it("skips phone alarms, old snapshots, other hosts and replays, but delivers a new due time", () => {
    const due = (at: number) => ({
      m: {
        id: "m",
        updatedAt: at,
        value: { state: "in_progress" as const, remindAt: at, notifiedBy: "host", createdAt: 1 },
      },
    });
    const seen = new Map([["m", 30]]);
    const alerts = (at: number, me = "host") => phoneReminderAlerts(due(at), me, 10, device, seen);
    expect([alerts(5), alerts(20), alerts(30), alerts(40, "other")].flat()).toEqual([]);
    expect(alerts(40)).toMatchObject([{ id: "m", at: 40 }]);
  });
});

it("distinguishes a loaded empty draft document from one still loading", () => {
  expect(phoneDraftValue(undefined)).toBeUndefined();
  expect(phoneDraftValue(null)).toBeNull();
  expect(phoneDraftValue({ id: "g:work", updatedAt: 5, value: null })).toBeNull();
});
