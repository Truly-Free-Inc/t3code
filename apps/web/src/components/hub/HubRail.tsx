import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  SettingsIcon,
  SquareTerminalIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import { useExtensionModeLabel } from "../../extensions/ExtensionSidebar";
import { isHomeDraftOpen } from "../../homeDraft";
import { cn } from "../../lib/utils";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { appSectionHref, type AppSection } from "../sidebar/mainAppLocation";
import {
  BotsSwitcherBadge,
  CodeSwitcherBadge,
  MessagingSwitcherBadge,
  SidebarModeSwitcher,
  type SidebarModeSwitcherProps,
} from "../sidebar/SidebarModeSwitcher";
import {
  handleSplitAltClick,
  handleSplitAuxClick,
  handleSplitKeyDown,
  showSplitContextMenu,
} from "../split/openInSplit";
import type { PaneTarget } from "../split/paneTargets";
import { splitDragSourceProps } from "../split/useSplitDrag";
import { T3Wordmark } from "../T3Wordmark";
import { useSidebarMobile } from "../ui/sidebar";
import { useHubRailSlot } from "./hubRail.logic";

const SETTINGS_TARGET: PaneTarget = { kind: "settings", section: "general" };

function HubRailButton({
  active,
  open = false,
  icon,
  label,
  badge,
  className,
  ...props
}: {
  readonly active: boolean;
  /** Showing in the workspace while the sidebar lists another section. */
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

function HubRailSections({
  mode,
  openWorkspaceSections,
  codeThreads,
  botThreads,
  activeThreadKey,
  onModeChange,
}: SidebarModeSwitcherProps) {
  const gt = useGT();
  const router = useRouter();
  const extensionLabel = useExtensionModeLabel();

  const openSection = (section: AppSection) => {
    onModeChange(section);
    const href = appSectionHref(section);
    if (router.state.location.href !== href) void router.navigate({ href });
  };
  const sectionProps = (section: AppSection) => ({
    active: mode === section,
    open: openWorkspaceSections.has(section),
    onClick: () => openSection(section),
  });

  return (
    <>
      <HubRailButton
        {...sectionProps("code")}
        icon={<SquareTerminalIcon />}
        label={gt`Agents`}
        badge={
          <CodeSwitcherBadge
            threads={codeThreads}
            activeThreadKey={activeThreadKey}
            hidden={mode === "code"}
          />
        }
      />
      <HubRailButton
        {...sectionProps("messaging")}
        icon={<MessagesSquareIcon />}
        label={gt`Messaging`}
        badge={<MessagingSwitcherBadge hidden={mode === "messaging"} />}
      />
      <HubRailButton
        {...sectionProps("bots")}
        icon={<BotIcon />}
        label={gt`Bots`}
        badge={<BotsSwitcherBadge botThreads={botThreads} activeThreadKey={activeThreadKey} />}
      />
      {extensionLabel === null ? null : (
        <HubRailButton
          {...sectionProps("extension")}
          icon={<LayoutGridIcon />}
          label={extensionLabel}
        />
      )}
    </>
  );
}

/** The section switcher: in the rail on wide screens, in the sidebar sheet on phones. */
export function HubSectionSwitcher(props: SidebarModeSwitcherProps) {
  const { isMobile } = useSidebarMobile();
  const slot = useHubRailSlot((state) => state.slot);
  if (isMobile) return <SidebarModeSwitcher {...props} />;
  return slot === null ? null : createPortal(<HubRailSections {...props} />, slot);
}

function HubRailSettings() {
  const gt = useGT();
  const navigate = useNavigate();
  const active = useLocation({ select: ({ pathname }) => /^\/settings(\/|$)/.test(pathname) });
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const label = gt`Settings`;
  return (
    <HubRailButton
      active={active}
      icon={<SettingsIcon />}
      label={label}
      badge={hasMcpFailures ? <span className="size-1.5 rounded-full bg-warning" /> : null}
      {...splitDragSourceProps({ kind: "target", target: SETTINGS_TARGET, title: label })}
      onClick={(event) => {
        if (handleSplitAltClick(event, SETTINGS_TARGET, label)) return;
        void navigate({ to: "/settings" });
      }}
      onAuxClick={(event) => {
        handleSplitAuxClick(event, SETTINGS_TARGET, label);
      }}
      onKeyDown={(event) => {
        handleSplitKeyDown(event, SETTINGS_TARGET, label);
      }}
      onContextMenu={(event) => {
        void showSplitContextMenu(event, SETTINGS_TARGET, label);
      }}
    />
  );
}

/** The Hub's outer navigation. It stays put when the sidebar collapses. */
export function HubRail() {
  const gt = useGT();
  const router = useRouter();
  const setSlot = useHubRailSlot((state) => state.setSlot);
  return (
    <nav
      aria-label={gt`The Hub`}
      data-hub-rail=""
      className={cn(
        "relative z-20 hidden h-full w-(--hub-rail-width) shrink-0 flex-col items-center border-r border-sidebar-border bg-hub-rail px-1.5 pb-2 text-sidebar-foreground md:flex",
        isElectron && "drag-region",
      )}
    >
      {/* macOS draws the window buttons over the top of the rail. */}
      <div className="flex h-(--workspace-topbar-height) shrink-0 items-center in-[[data-hub-window-buttons]]:mt-7">
        <Link
          to="/"
          aria-label={gt`The Hub home`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            // Home would replace itself with this same draft, leaving a duplicate Back stop.
            if (isHomeDraftOpen(router)) event.preventDefault();
          }}
          className="grid size-[min(2rem,calc(var(--workspace-topbar-height)-0.75rem))] place-items-center rounded-lg bg-primary text-primary-foreground outline-hidden [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-primary-foreground focus-visible:ring-inset"
        >
          <T3Wordmark className="w-[60%]" aria-hidden />
        </Link>
      </div>
      <div
        ref={setSlot}
        role="group"
        aria-label={gt`Workspace section`}
        className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-1 self-stretch overflow-y-auto px-1.5 pt-1 [scrollbar-width:none]"
      />
      <HubRailSettings />
    </nav>
  );
}
