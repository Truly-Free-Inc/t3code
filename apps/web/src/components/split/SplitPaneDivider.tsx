import { useGT } from "gt-react";
import { useRef } from "react";

/** How far one arrow key press moves a divider, as a share of the row. */
const KEYBOARD_STEP = 0.02;

/**
 * The handle between two split columns. Reports how far it moved as a share of the row's width,
 * measured from where the drag started, so the parent resizes from the shares it had then.
 */
export function SplitPaneDivider(props: {
  readonly valueNow: number;
  readonly onResizeStart: () => void;
  readonly onResize: (deltaFromStart: number) => void;
  readonly onStep: (delta: number) => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  const drag = useRef<{ startX: number; rowWidth: number } | null>(null);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={gt("Resize split panes")}
      aria-valuenow={Math.round(props.valueNow * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      data-split-pane-divider
      className="group relative z-10 w-px shrink-0 cursor-col-resize bg-border outline-none [-webkit-app-region:no-drag] focus-visible:bg-ring"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const row = event.currentTarget.parentElement;
        if (!row) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { startX: event.clientX, rowWidth: row.getBoundingClientRect().width };
        props.onResizeStart();
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (current === null || current.rowWidth <= 0) return;
        props.onResize((event.clientX - current.startX) / current.rowWidth);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={props.onReset}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") props.onStep(-KEYBOARD_STEP);
        else if (event.key === "ArrowRight") props.onStep(KEYBOARD_STEP);
        else return;
        event.preventDefault();
      }}
    >
      {/* A wider invisible hit area than the 1px line. */}
      <span aria-hidden className="absolute inset-y-0 -right-1 -left-1 group-hover:bg-ring/40" />
    </div>
  );
}
