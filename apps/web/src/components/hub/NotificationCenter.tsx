import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  reviewTarget,
  filterNotifications,
  needsAction,
  type Notice,
  type NoticeAction,
} from "@t3tools/client-runtime/state/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useContext, useState } from "react";
import { notifications, setNotificationCenter, useNotificationCenter } from "~/state/notifications";
import { syncSidebarModeForSection } from "~/sidebarModeStore";
import { Dialog, DialogPopup, DialogHeader, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { NotificationList } from "./NotificationList";

export function NotificationCenter() {
  const open = useNotificationCenter((state) => state.open);
  return (
    <Dialog open={open} onOpenChange={setNotificationCenter}>
      <DialogPopup className="flex h-[min(76dvh,42rem)] flex-col sm:max-w-2xl">
        {open && <Inbox />}
      </DialogPopup>
    </Dialog>
  );
}
function Inbox() {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const { rows, count, loading, failed } = useAtomValue(notifications.feed);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [actionOnly, setActionOnly] = useState(true);
  const visible = filterNotifications(rows, actionOnly, search, category);
  const update = (action: NoticeAction, items: readonly Notice[]) =>
    void notifications.act(registry, action, items);
  const open = (row: Notice) => {
    update("read", [row]);
    setNotificationCenter(false);
    const reference = reviewTarget(row);
    if (row.threadId && !reference) {
      syncSidebarModeForSection("code");
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: row.environmentId, threadId: row.threadId },
      });
    } else if (row.target && (row.kind === "Ping" || row.kind === "Huddle")) {
      syncSidebarModeForSection("messaging");
      void navigate({
        to: "/ping/chat",
        search: { c: row.target, ...(row.kind === "Ping" ? { m: row.id.slice(5) } : {}) },
      });
    } else if (reference)
      void navigate({
        to: "/pull-requests",
        search: {
          ...readPullRequestListPreferences(),
          repository: reference.repository,
          number: reference.number,
          selectedProjectId: reference.projectId,
          selectedEnvironmentId: row.environmentId,
          ...(reference.host ? { selectedHost: reference.host } : {}),
        },
      });
    else if (row.kind === "Tandem") void navigate({ to: "/settings/tandem" });
    else if (row.target === "desktop") void navigate({ to: "/settings/about" });
    else if (row.kind === "Update") void navigate({ to: "/settings/providers" });
    else void navigate({ to: "/settings/scheduled-tasks" });
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Notifications`}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-1 px-5">
        <Button
          size="sm"
          variant={actionOnly ? "secondary" : "ghost"}
          aria-pressed={actionOnly}
          onClick={() => setActionOnly(true)}
        >
          {gt`Needs action`} · {count}
        </Button>
        <Button
          size="sm"
          variant={!actionOnly ? "secondary" : "ghost"}
          aria-pressed={!actionOnly}
          onClick={() => setActionOnly(false)}
        >{gt`All`}</Button>
        <div className="ml-auto flex gap-1">
          <Button
            size="xs"
            variant="ghost"
            disabled={!rows.some((row) => !row.read)}
            onClick={() => update("read", rows)}
          >{gt`Mark all read`}</Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!rows.some((row) => !needsAction(row))}
            onClick={() =>
              update(
                "clear",
                rows.filter((row) => !needsAction(row)),
              )
            }
          >{gt`Clear read`}</Button>
        </div>
      </div>
      <div className="flex gap-2 px-5 py-3">
        <Input
          size="sm"
          aria-label={gt`Search notifications`}
          placeholder={gt`Search notifications`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="max-w-40 rounded-md border bg-background px-2 text-sm"
          aria-label={gt`Category`}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">{gt`All categories`}</option>
          {[...new Set(rows.map((row) => row.kind).concat(category || []))].sort().map((kind) => (
            <option key={kind}>{kind}</option>
          ))}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto border-t px-3 pb-4">
        {failed && (
          <p role="alert" className="p-3 text-sm">{gt`Couldn’t load some notifications.`}</p>
        )}
        {visible.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {loading
              ? gt`Loading…`
              : search || category
                ? gt`No matching notifications`
                : actionOnly
                  ? gt`Nothing needs your attention`
                  : gt`No notifications yet`}
          </p>
        ) : (
          <NotificationList rows={visible} update={update} open={open} />
        )}
      </div>
    </>
  );
}
