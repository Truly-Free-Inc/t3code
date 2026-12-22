import { useEffect, useRef } from "react";

import {
  dartPath,
  headTransform,
  rippleRing,
  StudioCursorMotion,
  studioCursorTarget,
  trailPath,
} from "./studioAgentCursor.logic";
import { subscribeStudioAgentCursor } from "./studioAgentCursorEvents";

/** How long the cursor stays after the agent's last request before it fades. */
const IDLE_MS = 2500;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A simulated cursor over a Studio app that shows the agent working: it glides to each request's
 * spot and clicks when a command runs. Purely visual; it never touches the real pointer or the app.
 */
export function StudioAgentCursor(props: { readonly scope: string }) {
  const { scope } = props;
  const svgRef = useRef<SVGSVGElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drives the cursor's animation frames outside React from this scope's agent requests; nothing runs while it is still.
  useEffect(() => {
    const svg = svgRef.current;
    return svg === null ? undefined : driveStudioAgentCursor(svg, scope);
  }, [scope]);

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      data-studio-agent-cursor
      className="pointer-events-none absolute inset-0 size-full overflow-hidden opacity-0 transition-opacity duration-500 data-active:opacity-100 data-active:duration-100 motion-reduce:hidden"
    >
      <g data-part="ripples" className="drop-shadow-sm" />
      <g className="drop-shadow-sm">
        {/* A white rim under the black fill, so overlapping head and trail show one outline. */}
        <path
          data-part="head-rim"
          fill="none"
          className="stroke-white"
          strokeWidth={2.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <path data-part="trail-rim" fill="none" className="stroke-white" strokeWidth={2.5} />
        <path data-part="head" className="fill-black" />
        <path data-part="trail" className="fill-black" />
      </g>
    </svg>
  );
}

function driveStudioAgentCursor(svg: SVGSVGElement, scope: string): () => void {
  const view = svg.ownerDocument.defaultView;
  if (view === null) return () => {};
  const part = (name: string) => svg.querySelector(`[data-part="${name}"]`);
  const headRim = part("head-rim");
  const trailRim = part("trail-rim");
  const head = part("head");
  const trail = part("trail");
  const rippleLayer = part("ripples");
  if (!headRim || !trailRim || !head || !trail || !rippleLayer) return () => {};

  const rings = new Map<number, SVGCircleElement>();
  let motion: StudioCursorMotion | null = null;
  let frame: number | null = null;
  let idleTimer: number | null = null;
  let pending = 0;
  const now = () => view.performance.now() / 1000;

  const render = (cursor: StudioCursorMotion, time: number): boolean => {
    const state = cursor.evaluate(time);
    const shape = dartPath(state.morph, state.tucked);
    const transform = headTransform(state);
    const tail = state.trail.length === 0 ? "" : trailPath(state, state.trail);
    for (const path of [headRim, head]) {
      path.setAttribute("d", shape);
      path.setAttribute("transform", transform);
    }
    trailRim.setAttribute("d", tail);
    trail.setAttribute("d", tail);

    const live = new Set<number>();
    for (const ripple of state.ripples) {
      live.add(ripple.id);
      let ring = rings.get(ripple.id);
      if (ring === undefined) {
        ring = svg.ownerDocument.createElementNS(SVG_NS, "circle");
        ring.setAttribute("fill", "none");
        ring.setAttribute("class", "stroke-white");
        ring.setAttribute("cx", String(ripple.x));
        ring.setAttribute("cy", String(ripple.y));
        rippleLayer.append(ring);
        rings.set(ripple.id, ring);
      }
      const look = rippleRing(ripple, time);
      ring.setAttribute("r", String(look.radius));
      ring.setAttribute("stroke-width", String(look.width));
      ring.setAttribute("opacity", String(look.opacity));
    }
    for (const [id, ring] of rings) {
      if (live.has(id)) continue;
      ring.remove();
      rings.delete(id);
    }
    return state.animating;
  };

  const tick = () => {
    frame = null;
    if (motion !== null && render(motion, now())) frame = view.requestAnimationFrame(tick);
  };
  const wake = () => {
    if (frame === null) frame = view.requestAnimationFrame(tick);
  };
  const clearIdle = () => {
    if (idleTimer !== null) view.clearTimeout(idleTimer);
    idleTimer = null;
  };

  const unsubscribe = subscribeStudioAgentCursor(scope, (event) => {
    if (event.type === "start") {
      pending += 1;
      const { width, height } = svg.getBoundingClientRect();
      // Reduced motion hides the cursor; a hidden tab has no box to move in.
      if (view.matchMedia(REDUCED_MOTION).matches || width < 16 || height < 16) return;
      const time = now();
      motion ??= new StudioCursorMotion({ x: width / 2, y: height / 2 }, time);
      motion.moveTo(studioCursorTarget(event.key, event.sequence, width, height), time);
      clearIdle();
      svg.dataset.active = "";
      wake();
      return;
    }
    pending = Math.max(0, pending - 1);
    if (motion === null || svg.dataset.active === undefined) return;
    if (event.click) {
      motion.click(now());
      wake();
    }
    if (pending > 0) return;
    clearIdle();
    idleTimer = view.setTimeout(() => {
      idleTimer = null;
      delete svg.dataset.active;
    }, IDLE_MS);
  });

  return () => {
    unsubscribe();
    clearIdle();
    if (frame !== null) view.cancelAnimationFrame(frame);
  };
}
