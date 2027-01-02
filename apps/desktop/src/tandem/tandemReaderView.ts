import type { TandemReaderBlock } from "@t3tools/contracts/tandemSurface";
import type { TandemWindowMessage, TandemWindowUpdate } from "./TandemWindowMessages.ts";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

const palette = [
  "var(--blue)",
  "#159a97",
  "#e68a27",
  "#9866db",
  "#d95895",
  "#706bd9",
  "#36a85a",
  "#e56251",
];

function chart(
  parent: HTMLElement,
  labels: readonly string[],
  series: readonly TandemReaderBlock[],
  line: boolean,
) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const width = 372;
  const height = 36;
  svg.setAttribute("viewBox", `0 -2 ${width} ${height + 4}`);
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    series
      .map(({ props }) =>
        [props.name, ...(props.values ?? []).map((v, i) => `${labels[i] ?? ""} ${v}`)].join(", "),
      )
      .join(". "),
  );
  const shape = (tag: string, attrs: Record<string, string | number>) => {
    const node = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    svg.append(node);
  };
  const values = series.flatMap((s) => s.props.values ?? []);
  const scale = Math.max(Number.MIN_VALUE, ...values.map(Math.abs));
  const top = Math.max(0, ...values) / scale;
  const bottom = Math.min(0, ...values) / scale;
  const y = (v: number) => (height * (top - v / scale)) / (top - bottom || 1);
  const count = Math.max(1, labels.length, ...series.map((s) => s.props.values?.length ?? 0));
  const step = width / count;
  const bar = (step * 0.75) / Math.max(1, series.length);
  shape("line", { x1: 0, x2: width, y1: y(0), y2: y(0), stroke: "var(--hairline)" });
  series.forEach(({ props }, i) => {
    const color = palette[i % palette.length]!;
    const legend = element("div");
    const dot = element("span", "●");
    dot.style.color = color;
    const points = props.values ?? [];
    legend.append(dot, props.name ?? "", element("strong", points.at(-1)?.toLocaleString()));
    if (props.omitted) legend.append(element("small", props.omitted));
    parent.append(legend);
    const coords = points.map((value, j) => {
      const x = (j + 0.5) * step;
      if (!line)
        shape("rect", {
          x: x - step * 0.375 + i * bar,
          y: Math.min(y(value), y(0)),
          width: bar * 0.92,
          height: Math.abs(y(value) - y(0)),
          rx: Math.min(3, bar / 3),
          fill: color,
        });
      else if (count < 30) shape("circle", { cx: x, cy: y(value), r: 2, fill: color });
      return `${x},${y(value)}`;
    });
    if (line)
      shape("polyline", {
        points: coords.join(" "),
        fill: "none",
        stroke: color,
        "stroke-width": 2,
      });
  });
  const axis = element("footer");
  for (const label of labels.length > 8 ? [labels[0], labels.at(-1)] : labels)
    axis.append(element("span", label));
  parent.append(svg, axis);
}

/** The CSP forbids scripts, navigation and remote assets. Model strings are only text nodes. */
export function readerBlocks(
  update: Extract<TandemWindowUpdate, { view: "reader" }>,
  send: (message: TandemWindowMessage) => void,
) {
  if (!update.blocks?.length) return null;
  function draw({ kind, props: p, children = [] }: TandemReaderBlock): HTMLElement {
    const box = element("section");
    box.dataset.kind = kind;
    box.dataset.tone = p.tone ?? p.status ?? "";
    if (p.title) box.append(element("strong", p.title));
    switch (kind) {
      case "Card":
      case "Tab":
      case "Facts":
        box.append(...children.map(draw));
        break;
      case "Steps": {
        if (children.length > 1) {
          const progress = element("progress");
          progress.max = children.length;
          progress.value = children.filter((c) => c.props.status === "done").length;
          box.append(progress);
        }
        box.append(...children.map(draw));
        break;
      }
      case "Step": {
        const mark = element(
          "span",
          p.status === "done"
            ? "✓"
            : p.status === "active"
              ? "●"
              : p.status === "failed"
                ? "×"
                : "○",
        );
        mark.setAttribute("aria-label", p.status ?? "todo");
        box.prepend(mark);
        if (p.detail) box.append(element("span", p.detail));
        break;
      }
      case "Text":
      case "Callout":
        box.append(element("div", p.text));
        break;
      case "Code":
        if (p.language) box.append(element("small", p.language));
        box.append(element("code", p.text));
        break;
      case "List": {
        const list = element(p.ordered ? "ol" : "ul");
        for (const item of p.items ?? []) list.append(element("li", item));
        box.append(list);
        break;
      }
      case "Table": {
        const table = element("table");
        const header = table.createTHead().insertRow();
        for (const name of p.columns ?? []) header.append(element("th", name));
        const body = table.createTBody();
        for (const cells of p.rows ?? []) {
          const row = body.insertRow();
          for (const cell of cells) row.insertCell().textContent = cell;
        }
        box.append(table);
        break;
      }
      case "Fact":
        box.append(element("small", p.label), element("strong", p.value));
        break;
      case "Chart":
        chart(box, p.labels ?? [], children, p.kind === "line");
        break;
      case "Button": {
        const url = p.url ? URL.parse(p.url) : null;
        if (url && (url.protocol === "http:" || url.protocol === "https:")) {
          const button = element("button", p.label);
          button.append(element("strong", url.host), "↗");
          button.onclick = () => send({ type: "reader-link", url: url.href });
          box.append(button);
        } else box.append(element("span", `${update.sayLabel} ${p.say ?? p.label ?? ""}`));
        break;
      }
      case "Tabs": {
        const tabs = element("nav");
        box.append(tabs);
        children.forEach((child, index) => {
          const button = element("button", child.props.label);
          const body = draw(child);
          button.setAttribute("aria-pressed", String(index === 0));
          body.hidden = index !== 0;
          button.onclick = () => {
            for (const peer of tabs.children)
              peer.setAttribute("aria-pressed", String(peer === button));
            for (const peer of box.querySelectorAll<HTMLElement>(":scope > section"))
              peer.hidden = peer !== body;
          };
          tabs.append(button);
          box.append(body);
        });
        break;
      }
      case "Form": {
        const details = element("details");
        details.append(element("summary", p.name), ...children.map(draw));
        if (p.submitLabel) details.append(element("span", `${update.sayLabel} ${p.submitLabel}`));
        box.append(details);
        break;
      }
      case "Field":
        box.append(
          (p.label ?? "") + (p.required ? " *" : ""),
          element(
            "span",
            p.options?.join(" · ") ?? (p.kind === "checkbox" ? update.yesNoLabel : "…"),
          ),
        );
        break;
      default:
        throw new Error("Unknown reader block");
    }
    if (p.omitted) box.append(element("small", p.omitted));
    return box;
  }
  try {
    const fragment = document.createDocumentFragment();
    if (update.leadIn) fragment.append(element("div", update.leadIn));
    fragment.append(...update.blocks.map(draw));
    return fragment;
  } catch {
    return null;
  }
}
