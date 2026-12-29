import { describe, expect, it } from "vite-plus/test";
import { pingUnreadCount, workspaceBadges } from "@t3tools/client-runtime/state/workspace-badges";
import {
  PLACE_ENABLED,
  enabledNavigationTabs,
  selectedPlace,
  workspacePlaces,
} from "./navigation-tab-order";

describe("workspace places", () => {
  it("inserts Work before the secondary places and keeps Settings last", () => {
    expect(workspacePlaces(enabledNavigationTabs())).toEqual([
      "threads",
      "messaging",
      "bots",
      "work",
      "pullRequests",
      "issues",
      "usage",
      "settings",
    ]);
  });

  it("retains saved order, honors hidden tabs and gates individual places", () => {
    const tabs = enabledNavigationTabs(["bots", "threads", "usage"], ["issues"]);
    expect(workspacePlaces(tabs)).toEqual([
      "bots",
      "threads",
      "usage",
      "messaging",
      "work",
      "pullRequests",
      "settings",
    ]);
    expect(workspacePlaces(tabs, { ...PLACE_ENABLED, messaging: false, bots: false })).toEqual([
      "threads",
      "work",
      "usage",
      "pullRequests",
      "settings",
    ]);
    expect(workspacePlaces([])).toEqual(["work", "settings"]);
  });

  it("maps detail routes and the selected list to their own place", () => {
    expect(selectedPlace("bots", "Thread")).toBe("threads");
    expect(selectedPlace("messaging", "SettingsEnvironments")).toBe("settings");
    expect(selectedPlace("pullRequests", "Home")).toBe("pullRequests");
  });

  it("counts mentions once and ignores hidden and empty badges", () => {
    const messaging = pingUnreadCount([{ unreadCount: 3, mentionCount: 2 }, { mentionCount: 1 }]);
    expect(
      workspaceBadges(workspacePlaces(enabledNavigationTabs()), { threads: 2, messaging, bots: 0 }),
    ).toEqual({ badges: { threads: 2, messaging: 4 }, total: 6 });
    expect(
      workspaceBadges(workspacePlaces(enabledNavigationTabs([], ["messaging"])), { messaging }),
    ).toEqual({ badges: {}, total: 0 });
  });
});
