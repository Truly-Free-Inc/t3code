import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  SettingsIcon,
  createLucideIcon,
} from "lucide-react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import { useExtensionModeLabel } from "../../extensions/ExtensionSidebar";
import { cn } from "../../lib/utils";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { appSectionHref, shownCompanyAppId, type AppSection } from "../sidebar/mainAppLocation";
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
import { HubRailApps } from "./companyApps/HubRailApps";
import { useHubRailSlot } from "./hubRail.logic";
import { HubRailButton } from "./HubRailButton";

// Lucide's square-terminal. Imported from there, it is shared with a lazy page and becomes one more
// file every page downloads at startup.
const AgentsIcon = createLucideIcon("square-terminal", [
  ["path", { d: "m7 11 2-2-2-2", key: "prompt" }],
  ["path", { d: "M11 13h4", key: "input" }],
  ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2", key: "frame" }],
]);

const SETTINGS_TARGET: PaneTarget = { kind: "settings", section: "general" };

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
  // On a company app's page the sidebar waits closed, so no section is the one on screen.
  const companyAppShown = useLocation({
    select: ({ pathname }) => shownCompanyAppId(pathname) !== null,
  });

  const openSection = (section: AppSection) => {
    onModeChange(section);
    const href = appSectionHref(section);
    if (router.state.location.href !== href) void router.navigate({ href });
  };
  const sectionProps = (section: AppSection) => ({
    active: mode === section && !companyAppShown,
    open: openWorkspaceSections.has(section) && !companyAppShown,
    onClick: () => openSection(section),
  });

  return (
    <>
      <HubRailButton
        {...sectionProps("code")}
        icon={<AgentsIcon />}
        label={gt`Agents`}
        badge={
          <CodeSwitcherBadge
            threads={codeThreads}
            activeThreadKey={activeThreadKey}
            hidden={mode === "code" && !companyAppShown}
          />
        }
      />
      <HubRailButton
        {...sectionProps("messaging")}
        icon={<MessagesSquareIcon />}
        label={gt`Messaging`}
        badge={<MessagingSwitcherBadge hidden={mode === "messaging" && !companyAppShown} />}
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
      <div
        aria-hidden
        className="mt-3 mb-2 grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground in-[[data-hub-window-buttons]]:mt-10"
      >
        <T3Wordmark className="w-[60%]" />
      </div>
      <div className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-1 self-stretch overflow-y-auto px-1.5 pt-1 [scrollbar-width:none]">
        <div
          ref={setSlot}
          role="group"
          aria-label={gt`Workspace section`}
          className="flex flex-col gap-1"
        />
        <HubRailApps />
      </div>
      <HubRailSettings />
    </nav>
  );
}
