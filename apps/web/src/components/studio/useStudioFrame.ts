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
import { createStudioFrameSession, type StudioFrameForwardedEvents } from "./studioFrameSession";
import { createStudioFrameNonce, type StudioHostConnection } from "./studioHost";
import {
  INITIAL_STUDIO_FRAME_STATE,
  studioHostStatus,
  type StudioFrameState,
} from "./studioPanelModel";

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
  /** The frame's secret for its URL fragment; fixed for the frame's life, so reloads keep it. */
  readonly nonce: string;
  /** Ref for the frame element: connects when it mounts and disposes when it goes. */
  readonly frameRef: (frame: HTMLIFrameElement | null) => (() => void) | undefined;
  readonly onLoad: () => void;
  /** Handlers the frame's events also go to; set with useStudioFrameForwarding. */
  readonly forwardedRef: RefObject<StudioFrameForwardedEvents>;
} {
  const { scope, appId, threadId, documentPath, view } = input;
  const [nonce] = useState(createStudioFrameNonce);
  const [state, setState] = useState<StudioFrameState>(INITIAL_STUDIO_FRAME_STATE);
  const [connection, setConnection] = useState<StudioHostConnection | null>(null);
  const forwardedRef = useRef<StudioFrameForwardedEvents>({});
  const focused = useSyncExternalStore(subscribeFocus(view), () => view.document.hasFocus());
  const sessionRef = useRef<ReturnType<typeof createStudioFrameSession>>(null);
  const registrationRef = useRef<{ readonly scope: string; readonly unregister: () => void }>(null);

  const frameRef = useStableCallback((frame: HTMLIFrameElement | null) => {
    if (!frame) return undefined;
    const session = createStudioFrameSession({
      frame,
      view,
      nonce,
      events: {
        save: (file) => forwardedRef.current.save?.(file),
        handoff: (file) => forwardedRef.current.handoff?.(file),
        failed: (error, id) => forwardedRef.current.failed?.(error, id),
      },
      onChange: (snapshot) => {
        setConnection(snapshot.connection);
        setState(snapshot.state);
      },
    });
    sessionRef.current = session;
    return () => {
      session.dispose();
      if (sessionRef.current === session) sessionRef.current = null;
      setConnection(null);
    };
  });

  const onLoad = useStableCallback(() => sessionRef.current?.load());

  // Replaces the entry in place on every status change, so watchers never see the scope empty.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this frame's status to the window's Studio connections for agent control
  useEffect(() => {
    if (!connection) return;
    registrationRef.current = {
      scope,
      unregister: registerStudioConnection(scope, {
        connection,
        status: studioHostStatus({ focused, threadId, appId, documentPath, frame: state }),
        apiSettled: state.api !== null,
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
    nonce,
    frameRef,
    forwardedRef,
    onLoad,
  };
}

/** Sends the frame's save, hand-off and failure events on to the latest handlers given here. */
export function useStudioFrameForwarding(
  forwardedRef: RefObject<StudioFrameForwardedEvents>,
  events: StudioFrameForwardedEvents,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the frame's stable event handlers read the latest handlers from this ref
  useInsertionEffect(() => {
    forwardedRef.current = events;
  });
}
