import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { closedStudioHostStatus } from "./studioAutomationDispatch";
import { registerStudioConnection } from "./studioConnections";
import { studioSession, studioTabScope, useStudioStore } from "./studioStore";
import {
  chooseStudioTab,
  markStudioTabUsed,
  openStudioTab,
  studioScopeIsDirty,
} from "./studioTabs";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
const scopeOf = (surfaceId: string) => studioTabScope(ref, surfaceId);

beforeEach(() => {
  useStudioStore.setState({ sessions: {} });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    terminalObservationsByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

describe("chooseStudioTab", () => {
  it("prefers the selected tab, then the latest showing the app, then the latest", () => {
    const store = useRightPanelStore.getState();
    expect(chooseStudioTab(ref)).toBeNull();
    const vector = store.openStudio(ref);
    const photo = store.openStudio(ref);
    const plain = store.openStudio(ref);
    useStudioStore.getState().selectApp(scopeOf(vector), "vectorcraft");
    useStudioStore.getState().selectApp(scopeOf(photo), "photocraft");
    useStudioStore.getState().selectApp(scopeOf(plain), "photocraft");
    expect(chooseStudioTab(ref, "vectorcraft")).toBe(plain);

    store.openDevice(ref, { hostId: "h", deviceId: "d", platform: "ios", name: "Phone" });
    // Never shown: tab order decides.
    expect(chooseStudioTab(ref)).toBe(plain);
    markStudioTabUsed(scopeOf(vector));
    markStudioTabUsed(scopeOf(photo));
    expect(chooseStudioTab(ref)).toBe(photo);
    expect(chooseStudioTab(ref, "vectorcraft")).toBe(vector);
    expect(chooseStudioTab(ref, "photocraft")).toBe(photo);
  });
});

describe("openStudioTab", () => {
  it("adds a tab only when the thread has none, and reuses it after", async () => {
    await expect(openStudioTab(ref, { appId: "vectorcraft" })).resolves.toBe(true);
    const [tab] = panel().surfaces;
    expect(tab?.kind).toBe("studio");
    await openStudioTab(ref, {
      appId: "photocraft",
      document: { environmentId: "env-1", cwd: "/ws", relativePath: "a.png" },
    });
    expect(panel().surfaces).toEqual([tab]);
    expect(studioSession(useStudioStore.getState().sessions, scopeOf(tab!.id))).toMatchObject({
      appId: "photocraft",
      document: { relativePath: "a.png" },
    });
  });

  it("doesn't ask about unsaved work it would keep", async () => {
    const tab = useRightPanelStore.getState().openStudio(ref);
    const scope = scopeOf(tab);
    useStudioStore.getState().selectApp(scope, "vectorcraft");
    const unregister = registerStudioConnection(scope, {
      connection: { open() {}, saved() {}, signIn() {}, request: async () => null, dispose() {} },
      status: { ...closedStudioHostStatus(true), open: true, appId: "vectorcraft", dirty: true },
    });
    expect(studioScopeIsDirty(scope)).toBe(true);
    // Showing the app the tab already has discards nothing, so it opens without a dialog.
    await expect(openStudioTab(ref, { appId: "vectorcraft" })).resolves.toBe(true);
    expect(studioSession(useStudioStore.getState().sessions, scope).appId).toBe("vectorcraft");
    unregister();
    expect(studioScopeIsDirty(scope)).toBe(false);
  });
});
