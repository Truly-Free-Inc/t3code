import { expect, it } from "vite-plus/test";
import { filterNotifications, needsAction } from "./notifications.ts";
it("keeps read pending requests in action and matches project names without case", () => {
  const row = {
    id: "q",
    kind: "Question",
    title: "Deploy",
    project: "Staging",
    read: true,
    pending: true,
    at: 1,
    threadId: null,
    target: null,
  } as const;
  const rows = [row, { ...row, pending: false }];
  expect(rows.filter(needsAction)).toEqual([row]);
  expect(filterNotifications(rows, true, "STAG", "Question")).toEqual([row]);
  expect(filterNotifications(rows, false, "", "")).toEqual(rows);
  expect(filterNotifications(rows, false, "", "Approval")).toEqual([]);
});
