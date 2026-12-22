import type { StudioAppId } from "@t3tools/contracts";
import {
  type RefObject,
  useEffect,
  useInsertionEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { registerStudioConnection } from "./studioConnections";
import { connectStudioHost, type StudioHostConnection, type StudioHostEvents } from "./studioHost";
import {
  INITIAL_STUDIO_FRAME_STATE,
  studioHostStatus,
  type StudioFrameState,
} from "./studioPanelModel";

/** How long after the page API answers a missing `ready` counts as no host bridge. */
const FILES_SETTLE_MS = 3_000;

type ForwardedEvents = Pick<StudioHostEvents, "save" | "handoff" | "failed">;

const focusSubscriptions = new WeakMap<Window, (listener: () => void) => () => void>();

/** One subscribe function per window, so useSyncExternalStore keeps its subscription. */
function subscribeFocus(view: Window) {
  let subscribe = focusSubscriptions.get(view);
  if (!subscribe) {
    subscribe = (listener) => {
      // Focus moving into the app's frame blurs the window, yet its document still has focus.
      view.addEventListener("focus", listener);
      view.addEventListener("blur", listener);
      return () => {
        view.removeEventListener("focus", listener);
        view.removeEventListener("blur", listener);
      };
    };
    focusSubscriptions.set(view, subscribe);
  }
  return subscribe;
}

/**
 * The live connection to one mounted app frame: what the app has said so far, and its entry in
 * the window's Studio connections, kept current for agent control.
 */
export function useStudioFrame(input: {
  readonly scope: string;
  readonly appId: StudioAppId;
  readonly threadId: string | null;
  readonly documentPath: string | null;
  readonly view: Window;
}): {
  readonly state: StudioFrameState;
  readonly connection: StudioHostConnection | null;
  /** Ref for the frame element: connects when it mounts and disposes when it goes. */
  readonly frameRef: (frame: HTMLIFrameElement | null) => (() => void) | undefined;
  readonly onLoad: () => void;
  /** Handlers the frame's events also go to; set with useStudioFrameForwarding. */
  readonly forwardedRef: RefObject<ForwardedEvents>;
} {
  const { scope, appId, threadId, documentPath, view } = input;
  const [state, setState] = useState<StudioFrameState>(INITIAL_STUDIO_FRAME_STATE);
  const [connection, setConnection] = useState<StudioHostConnection | null>(null);
  const forwardedRef = useRef<ForwardedEvents>({});
  const focused = useSyncExternalStore(subscribeFocus(view), () => view.document.hasFocus());

  const onReady = useStableCallback(() =>
    setState((current) => ({ ...current, ready: true, failure: null })),
  );
  const onDirty = useStableCallback((dirty: boolean) =>
    setState((current) => (current.dirty === dirty ? current : { ...current, dirty })),
  );
  const onApi = useStableCallback((available: boolean) => {
    setState((current) => ({ ...current, api: available }));
    setTimeout(() => setState((current) => ({ ...current, filesSettled: true })), FILES_SETTLE_MS);
  });
  const onFailed = useStableCallback((error: string, id: string | number | undefined) => {
    setState((current) => (current.ready ? current : { ...current, failure: error }));
    forwardedRef.current.failed?.(error, id);
  });
  const onSave: NonNullable<StudioHostEvents["save"]> = useStableCallback((file) =>
    forwardedRef.current.save?.(file),
  );
  const onHandoff: NonNullable<StudioHostEvents["handoff"]> = useStableCallback((file) =>
    forwardedRef.current.handoff?.(file),
  );

  const frameElementRef = useRef<HTMLIFrameElement | null>(null);
  const connectionRef = useRef<StudioHostConnection | null>(null);
  const registrationRef = useRef<{ readonly scope: string; readonly unregister: () => void }>(null);

  // Every page load gets a fresh connection and state, so the document and sign-in hooks see a
  // new connection and `ready` going false to true, and deliver to the reloaded app again.
  const connect = useStableCallback((frame: HTMLIFrameElement) => {
    connectionRef.current?.dispose();
    const next = connectStudioHost({
      frame,
      view,
      events: {
        ready: onReady,
        dirty: onDirty,
        api: onApi,
        failed: onFailed,
        save: onSave,
        handoff: onHandoff,
      },
    });
    connectionRef.current = next;
    setConnection(next);
    setState(INITIAL_STUDIO_FRAME_STATE);
  });

  const frameRef = useStableCallback((frame: HTMLIFrameElement | null) => {
    if (!frame) return undefined;
    frameElementRef.current = frame;
    connect(frame);
    return () => {
      connectionRef.current?.dispose();
      connectionRef.current = null;
      frameElementRef.current = null;
      setConnection(null);
    };
  });

  const onLoad = useStableCallback(() => {
    const frame = frameElementRef.current;
    if (state.loaded && frame) connect(frame);
    setState((current) => (current.loaded ? current : { ...current, loaded: true }));
  });

  // Replaces the entry in place on every status change, so watchers never see the scope empty.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this frame's status to the window's Studio connections for agent control
  useEffect(() => {
    if (!connection) return;
    registrationRef.current = {
      scope,
      unregister: registerStudioConnection(scope, {
        connection,
        status: studioHostStatus({ focused, threadId, appId, documentPath, frame: state }),
      }),
    };
  }, [connection, scope, focused, threadId, appId, documentPath, state]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes this frame from the window's Studio connections when it goes
  useEffect(() => {
    if (!connection) return;
    return () => {
      const registration = registrationRef.current;
      if (registration?.scope !== scope) return;
      registration.unregister();
      registrationRef.current = null;
    };
  }, [connection, scope]);

  return {
    state,
    connection,
    frameRef,
    forwardedRef,
    onLoad,
  };
}

/** Sends the frame's save, hand-off and failure events on to the latest handlers given here. */
export function useStudioFrameForwarding(
  forwardedRef: RefObject<ForwardedEvents>,
  events: ForwardedEvents,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the frame's stable event handlers read the latest handlers from this ref
  useInsertionEffect(() => {
    forwardedRef.current = events;
  });
}
