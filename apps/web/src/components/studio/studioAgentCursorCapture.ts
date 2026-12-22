import { changeClickPoint, changedRegion, type StudioFrameGrid } from "./studioAgentCursor.logic";

/** The agent cursor over one Studio scope, as the capture side sees it. */
export interface StudioAgentCursorOverlay {
  /** The app is on screen at this CSS size, and motion is allowed; null when it isn't. */
  readonly visibleSize: () => { readonly width: number; readonly height: number } | null;
  /** Glides to `point` (CSS px over the app) and clicks there. */
  readonly clickAt: (point: { readonly x: number; readonly y: number }) => void;
}

/** One command's capture: a "before" frame taken before it runs, compared after it returns. */
export interface StudioAgentCursorCommand {
  /** Resolves within the before-budget, so a slow capture never holds the command up long. */
  readonly before: () => Promise<StudioFrameGrid | null>;
  /** Runs after the command's response has gone back; never awaited by the response path. */
  readonly after: (before: StudioFrameGrid | null) => void;
}

export type StudioAppRequest = (
  method: string,
  params: unknown,
  timeoutMs: number,
) => Promise<unknown>;

export interface StudioAgentCursorCaptureDeps {
  readonly decode: (pngBase64: string) => Promise<StudioFrameGrid | null>;
  readonly now: () => number;
}

/** A frame younger than this still shows the app as it is: reuse it as the next "before". */
const FRESH_FRAME_MS = 3000;
/** The most a "before" capture may hold a command up; past it the diff is skipped. */
export const BEFORE_BUDGET_MS = 150;
const SCREENSHOT_TIMEOUT_MS = 5000;
/** Lets the app paint the command's result before the "after" frame. */
const AFTER_DELAY_MS = 50;

/** `ui.screenshot { data: true }` keys, as the server's studio tools read them. */
const PNG_KEYS = ["base64", "pngBase64", "png_base64", "png", "data"] as const;

export function screenshotPng(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  for (const key of PNG_KEYS) {
    const value = (raw as Readonly<Record<string, unknown>>)[key];
    if (typeof value === "string") return value.replace(/^data:image\/png;base64,/, "");
  }
  return undefined;
}

interface ScopeState {
  readonly overlay: StudioAgentCursorOverlay;
  frame: { readonly grid: StudioFrameGrid; readonly at: number } | null;
  capturing: boolean;
}

const sleep = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

export function createStudioAgentCursorCaptures(deps: StudioAgentCursorCaptureDeps) {
  const scopes = new Map<string, ScopeState>();

  /** One capture at a time per scope; null when busy, hidden or the app returns no PNG. */
  const capture = async (state: ScopeState, request: StudioAppRequest) => {
    if (state.capturing || state.overlay.visibleSize() === null) return null;
    state.capturing = true;
    try {
      const png = screenshotPng(
        await request("ui.screenshot", { data: true }, SCREENSHOT_TIMEOUT_MS),
      );
      return png === undefined ? null : await deps.decode(png);
    } catch {
      return null;
    } finally {
      state.capturing = false;
    }
  };

  return {
    /** Registers the overlay of `scope`; unregistering drops its frame. */
    register(scope: string, overlay: StudioAgentCursorOverlay): () => void {
      const state: ScopeState = { overlay, frame: null, capturing: false };
      scopes.set(scope, state);
      return () => {
        if (scopes.get(scope) === state) scopes.delete(scope);
      };
    },

    /** Starts a command's capture, or null when nothing would show it. */
    command(scope: string, request: StudioAppRequest): StudioAgentCursorCommand | null {
      const state = scopes.get(scope);
      if (state === undefined || state.overlay.visibleSize() === null) return null;
      const live = () => scopes.get(scope) === state;
      return {
        before: async () => {
          const frame = state.frame;
          if (frame !== null && deps.now() - frame.at < FRESH_FRAME_MS) return frame.grid;
          // A capture that misses the budget is discarded: it may show the command's result.
          return Promise.race([capture(state, request), sleep(BEFORE_BUDGET_MS)]);
        },
        after: (before) => {
          void sleep(AFTER_DELAY_MS)
            .then(() => (live() ? capture(state, request) : null))
            .then((grid) => {
              if (grid === null || !live()) return;
              state.frame = { grid, at: deps.now() };
              const size = state.overlay.visibleSize();
              const region = before === null ? null : changedRegion(before, grid);
              if (size === null || region === null) return;
              state.overlay.clickAt(changeClickPoint(region, size.width, size.height));
            });
        },
      };
    },
  };
}

/** Decodes a PNG and shrinks it to a grid about 160 cells wide. */
async function decodeFrameGrid(pngBase64: string): Promise<StudioFrameGrid | null> {
  const bytes = Uint8Array.from(atob(pngBase64), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const width = Math.min(160, bitmap.width);
  const height = Math.max(1, Math.round((bitmap.height * width) / Math.max(1, bitmap.width)));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (context === null || width < 1) {
    bitmap.close();
    return null;
  }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

export const studioAgentCursorCaptures = createStudioAgentCursorCaptures({
  decode: decodeFrameGrid,
  now: () => Date.now(),
});
