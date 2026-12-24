import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

export function HubRailButton({
  active,
  open = false,
  icon,
  label,
  badge,
  className,
  ...props
}: {
  readonly active: boolean;
  /** Open, but not what the page on screen belongs to. */
  readonly open?: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly badge?: ReactNode;
} & Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      data-open-in-workspace={open ? "true" : undefined}
      className={cn(
        "relative flex h-13 w-full shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg px-0.5 text-sidebar-muted-foreground outline-hidden [-webkit-app-region:no-drag] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active
          ? "bg-sidebar-row-selected text-sidebar-foreground"
          : "hover:bg-sidebar-foreground/8",
        className,
      )}
      {...props}
    >
      {active || open ? (
        <span
          aria-hidden
          data-active-workspace-indicator={open ? "" : undefined}
          className={cn(
            "absolute top-1/2 -left-1.5 w-[3px] -translate-y-1/2 rounded-r-full",
            active ? "h-7 bg-primary" : "h-2.5 bg-foreground/45",
          )}
        />
      ) : null}
      <span className="relative [&_svg]:size-5" aria-hidden>
        {icon}
      </span>
      <span className="max-w-full truncate text-3xs leading-tight font-medium tracking-tight">
        {label}
      </span>
      {badge ? (
        <span className="pointer-events-none absolute top-1.5 left-[calc(50%+0.5rem)] flex items-center justify-center [&>[data-switcher-badge]]:static">
          {badge}
        </span>
      ) : null}
    </button>
  );
}
