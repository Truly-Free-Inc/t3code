import { isStudioAppId, STUDIO_APPS, type StudioAppId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";

/** A workspace file the open app edits; its Save writes back to it. */
export interface StudioDocument {
  readonly environmentId: string;
  readonly cwd: string;
  readonly relativePath: string;
}

export interface StudioSession {
  readonly appId: StudioAppId;
  readonly document: StudioDocument | null;
  /** Bumped by `openDocument`, so the panel loads the same file again when asked twice. */
  readonly openRequestId: number;
}

/** A thread's panel uses its scoped thread key; each dedicated Studio window has its own scope. */
export const STUDIO_WINDOW_SCOPE = "studio-window";

/** The scope of one dedicated Studio window, by the window id in its URL. */
export const studioWindowScope = (windowId: string) => `${STUDIO_WINDOW_SCOPE}:${windowId}`;

export const isStudioWindowScope = (scope: string) =>
  scope === STUDIO_WINDOW_SCOPE || scope.startsWith(`${STUDIO_WINDOW_SCOPE}:`);

const DEFAULT_SESSION: StudioSession = {
  appId: STUDIO_APPS[0]!.id,
  document: null,
  openRequestId: 0,
};

interface StudioStore {
  readonly sessions: Readonly<Record<string, StudioSession>>;
  readonly selectApp: (scope: string, appId: StudioAppId) => void;
  readonly openDocument: (scope: string, appId: StudioAppId, document: StudioDocument) => void;
  readonly clearDocument: (scope: string) => void;
  /** Points the session at a file the app already shows (after Save As), without reopening it. */
  readonly setDocument: (scope: string, document: StudioDocument) => void;
}

export const studioSession = (
  sessions: Readonly<Record<string, StudioSession>>,
  scope: string,
): StudioSession => sessions[scope] ?? DEFAULT_SESSION;

export const useStudioStore = create<StudioStore>()(
  persist(
    (set) => ({
      sessions: {},
      selectApp: (scope, appId) =>
        set((state) => {
          const current = studioSession(state.sessions, scope);
          if (current.appId === appId) return state;
          // Another app cannot edit the open document.
          return {
            sessions: { ...state.sessions, [scope]: { ...current, appId, document: null } },
          };
        }),
      openDocument: (scope, appId, document) =>
        set((state) => {
          const current = studioSession(state.sessions, scope);
          return {
            sessions: {
              ...state.sessions,
              [scope]: { appId, document, openRequestId: current.openRequestId + 1 },
            },
          };
        }),
      clearDocument: (scope) =>
        set((state) => {
          const current = studioSession(state.sessions, scope);
          if (current.document === null) return state;
          return { sessions: { ...state.sessions, [scope]: { ...current, document: null } } };
        }),
      setDocument: (scope, document) =>
        set((state) => {
          const current = studioSession(state.sessions, scope);
          return { sessions: { ...state.sessions, [scope]: { ...current, document } } };
        }),
    }),
    {
      name: "thehub:studio:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      // Only the chosen app is remembered; a document reopens when someone asks for it.
      partialize: (state) => ({
        sessions: Object.fromEntries(
          Object.entries(state.sessions).map(([scope, session]) => [
            scope,
            { appId: session.appId },
          ]),
        ),
      }),
      merge: (persisted, current) => {
        const saved = (persisted as { readonly sessions?: unknown } | null | undefined)?.sessions;
        if (typeof saved !== "object" || saved === null) return current;
        const sessions: Record<string, StudioSession> = {};
        for (const [scope, value] of Object.entries(saved)) {
          const appId = (value as { readonly appId?: unknown } | null)?.appId;
          if (isStudioAppId(appId)) sessions[scope] = { ...DEFAULT_SESSION, appId };
        }
        return { ...current, sessions };
      },
    },
  ),
);
