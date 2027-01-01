import { insideRect, type Rect, type Spot } from "@t3tools/client-runtime/tandem-card-placement";
import { nearInk } from "@t3tools/client-runtime/tandem-ink";
import type { TandemInkMark } from "@t3tools/contracts/tandemSurface";
import type { TandemWindowMessage, TandemWindowUpdate } from "./TandemWindowMessages.ts";

const blue = "#4D8EFF";
const paint = (value: string | undefined, fallback: string) =>
  value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const room = () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
const move = (node: HTMLElement, p: Spot) => {
  node.style.transform = `translate(${p.x}px,${p.y}px)`;
};
function draw(mark: TandemInkMark) {
  const a = mark.points[0]!;
  const b = mark.points[1];
  const color = paint(mark.color, blue);
  const stroke = mark.stroke ?? 3;
  const vector = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const add = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS(vector.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    vector.append(el);
  };
  const base = { stroke: color, "stroke-width": stroke, fill: paint(mark.fill, "none") };
  switch (mark.shape) {
    case "circle":
    case "point":
      add("circle", { ...base, cx: a.x, cy: a.y, r: mark.radius ?? 14 });
      if (mark.shape === "point") add("circle", { cx: a.x, cy: a.y, r: 6, fill: color });
      break;
    case "highlight":
    case "rect":
      add("rect", {
        ...base,
        ...a,
        width: mark.width ?? 0,
        height: mark.height ?? 0,
        rx: mark.corner ?? 8,
        ...(mark.shape === "highlight"
          ? { fill: color, "fill-opacity": 0.18, "stroke-width": mark.stroke ?? 2 }
          : {}),
      });
      break;
    case "line":
    case "arrow": {
      if (!b) break;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const wing = (r: number) =>
        `${b.x - 14 * Math.cos(angle + r)} ${b.y - 14 * Math.sin(angle + r)}`;
      const tip = mark.shape === "arrow" ? ` M${wing(0.55)} L${b.x} ${b.y} L${wing(-0.55)}` : "";
      add("path", {
        ...base,
        fill: "none",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        d: `M${a.x} ${a.y} L${b.x} ${b.y}${tip}`,
      });
      break;
    }
  }
  vector.classList.add("enter");
  document.querySelector("#vectors")!.append(vector);
  let label: Rect | undefined;
  let badge: HTMLDivElement | undefined;
  if (mark.text) {
    badge = document.createElement("div");
    badge.textContent = mark.text;
    badge.className = "badge enter";
    badge.style.maxWidth = Math.min(innerWidth - 40, mark.wrap ?? 320) + "px";
    badge.style.fontSize = (mark.size ?? 15) + "px";
    badge.style.backgroundColor = paint(mark.background, "#172338");
    badge.style.borderColor = color;
    document.querySelector("#ink")!.append(badge);
    const width = badge.offsetWidth,
      height = badge.offsetHeight;
    let x = a.x,
      y = a.y;
    if (mark.shape === "point") {
      x += 20;
      y -= height / 2;
    }
    if (mark.shape === "callout") {
      y += (mark.height ?? 0) + 10;
      if (y + height > innerHeight) y = a.y - height - 10;
    }
    label = insideRect({ x, y, width, height }, room(), 5);
    move(badge, label);
  }
  const bounds = label ?? vector.getBoundingClientRect();
  // Put the button on the upper-right stroke so the pointer can actually reach it.
  const anchor =
    mark.shape === "circle"
      ? { x: a.x + (mark.radius ?? 0) * Math.SQRT1_2, y: a.y - (mark.radius ?? 0) * Math.SQRT1_2 }
      : b
        ? a.x > b.x || (a.x === b.x && a.y < b.y)
          ? a
          : b
        : { x: bounds.x + bounds.width, y: bounds.y };
  const close = insideRect(
    { x: anchor.x - 11, y: anchor.y - 11, width: 22, height: 22 },
    room(),
    2,
  );
  return {
    mark,
    label,
    close,
    remove: () => {
      vector.remove();
      badge?.remove();
    },
  };
}

export function inkView(send: (message: TandemWindowMessage) => void) {
  const button = document.querySelector("button")!;
  const agent = document.querySelector<HTMLElement>("#agent")!;
  const parked = document.querySelector<HTMLElement>("#parked")!;
  const review = document.querySelector<HTMLElement>("#review")!;
  const ring = review.querySelector<SVGCircleElement>("#progress")!;
  let showing: number | undefined;
  const faces = new Map<number, ReturnType<typeof draw>>();
  let offered: number | undefined;
  let active = false;
  let taking = false;
  const take = (on: boolean) => {
    if (taking === on) return;
    taking = on;
    send({ type: "ink-hover", on });
  };
  const hide = () => {
    button.hidden = true;
    offered = undefined;
    take(false);
  };
  button.onclick = () => {
    if (offered !== undefined) send({ type: "ink-close", id: offered });
    hide();
  };
  document.addEventListener("mousemove", (event) => {
    const p = { x: event.clientX, y: event.clientY };
    if (showing !== undefined) return;
    if (active) {
      move(agent, p);
      agent.hidden = false;
      return;
    }
    const current = offered === undefined ? undefined : faces.get(offered);
    const over =
      current !== undefined &&
      Math.hypot(p.x - current.close.x - 11, p.y - current.close.y - 11) <= 11;
    take(over);
    if (over) return;
    const hit = Array.from(faces.values()).findLast((f) => nearInk(f.mark, p, f.label));
    if (hit) {
      offered = hit.mark.id;
      move(button, hit.close);
      button.hidden = false;
      take(Math.hypot(p.x - hit.close.x - 11, p.y - hit.close.y - 11) <= 11);
    } else if (!current || Math.hypot(p.x - current.close.x - 11, p.y - current.close.y - 11) > 24)
      hide();
  });
  document.addEventListener("mouseleave", () => {
    hide();
    agent.hidden = true;
  });
  return (update: Extract<TandemWindowUpdate, { view: "ink" | "agent" }>) => {
    hide();
    if (update.view === "agent") {
      active = update.following;
      parked.hidden = !update.parked;
      if (update.parked) move(parked, update.parked);
      const pill = update.review;
      review.hidden = !pill;
      if (pill) {
        move(review, pill);
        review.style.width = pill.width + "px";
        if (showing !== pill.id) {
          review.querySelector("span")!.textContent = "Tab to " + pill.label;
          ring.getAnimations().forEach((animation) => animation.cancel());
          ring.animate([{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }], {
            duration: pill.seconds * 1000,
            fill: "forwards",
          });
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (showing === pill.id) send({ type: "review-shown", id: pill.id });
            }),
          );
        }
      }
      showing = pill?.id;
      agent.querySelector("svg")!.style.transform = "rotate(" + (update.degrees ?? 0) + "deg)";
      agent.hidden = update.at === null;
      if (update.at) {
        move(agent, update.at);
        agent.style.setProperty("--accent", paint(update.color, blue));
        agent.querySelector("span")!.hidden = update.style !== "named";
        for (const id of ["arrow", "orb", "reticle"]) {
          const show =
            id === "arrow"
              ? update.style === "named" || update.style === "hybrid"
              : id === update.style || (id === "reticle" && update.style === "hybrid");
          agent.querySelector<SVGElement>("#" + id)!.style.display = show ? "" : "none";
        }
      }
      return;
    }
    button.setAttribute("aria-label", update.closeLabel);
    const ids = new Set(update.marks.map((m) => m.id));
    for (const [id, face] of faces) {
      if (!ids.has(id)) {
        face.remove();
        faces.delete(id);
      }
    }
    for (const mark of update.marks) {
      if (!faces.has(mark.id)) faces.set(mark.id, draw(mark));
    }
  };
}
