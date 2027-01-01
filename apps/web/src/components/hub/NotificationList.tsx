import type { Notice, NoticeAction } from "@t3tools/client-runtime/state/notifications";
import { useGT } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { Button } from "../ui/button";

export function NotificationList({
  rows,
  open,
  update,
}: {
  rows: readonly Notice[];
  open: (row: Notice) => void;
  update: (action: NoticeAction, rows: readonly Notice[]) => void;
}) {
  const gt = useGT();
  return (
    <ul className="divide-y divide-border/60">
      {rows.map((row) => (
        <li
          className="flex items-center gap-1 rounded-lg px-2 hover:bg-muted/50"
          key={row.environmentId + ":" + row.id}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-md py-3 text-left focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => open(row)}
          >
            <span
              className={
                row.read ? "size-2 shrink-0" : "size-2 shrink-0 rounded-full bg-hub-rail-accent"
              }
            />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                  {row.kind}
                </span>
                {row.pending ? gt`Pending` : row.read ? gt`Read` : gt`Unread`}
                <time className="ml-auto" dateTime={new Date(row.at).toISOString()}>
                  {new Date(row.at).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </span>
              <span className="truncate text-sm font-medium">{row.title}</span>
              {row.project && (
                <span className="truncate text-xs text-muted-foreground">{row.project}</span>
              )}
            </span>
          </button>
          {!row.read && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Mark read`}
              onClick={() => update("read", [row])}
            >
              <CheckIcon />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Dismiss`}
            onClick={() => update("dismiss", [row])}
          >
            <XIcon />
          </Button>
        </li>
      ))}
    </ul>
  );
}
