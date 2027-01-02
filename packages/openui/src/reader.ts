import { isElementNode } from "@openuidev/lang-core";
import { z } from "zod/v4";

import {
  CHART_MAX_POINTS,
  CHART_MAX_SERIES,
  OPENUI_MAX_LIST_ITEMS,
  OPENUI_MAX_TABLE_COLUMNS,
  OPENUI_MAX_TABLE_ROWS,
  OPENUI_MAX_TABS,
} from "./expandedSize.ts";
import { HUB_OPENUI_PROPS, type HubOpenUiComponentName } from "./library.ts";
import { openUiFences, parseOpenUiProgram } from "./program.ts";
import { sanitizeOpenUiUrl, stripInvisible } from "./safety.ts";

export interface ReaderBlock {
  readonly kind: HubOpenUiComponentName;
  readonly props: Record<string, unknown>;
  readonly children?: readonly ReaderBlock[];
}

interface ReaderAnswer {
  readonly text: string;
  readonly leadIn?: string;
  readonly blocks?: readonly ReaderBlock[];
}

// Only literal destinations and suggested words survive. Never forward an action or run a plan.
const literalAction = z.object({
  k: z.literal("Comp"),
  name: z.enum(["OpenUrl", "ToAssistant"]),
  args: z.array(z.unknown()),
});
const literalString = z.object({ k: z.literal("Str"), v: z.string() });
function button(label: string, action: unknown) {
  const call = literalAction.safeParse(action).data;
  const value = literalString.safeParse(call?.args[0]).data?.v;
  if (call?.name === "OpenUrl") {
    const url = sanitizeOpenUiUrl(value);
    if (url) return { label, url };
  }
  return { label, say: call?.name === "ToAssistant" && value ? stripInvisible(value) : label };
}

// lang-core checks scalar types but can place a known component in the wrong list.
// The refs in library.ts are the prop schemas themselves.
const schema = HUB_OPENUI_PROPS;
const childTypes: Partial<Record<HubOpenUiComponentName, readonly unknown[]>> = {
  Card: schema.Card.shape.children.element.options,
  Tab: schema.Tab.shape.children.element.options,
  Tabs: [schema.Tabs.shape.items.element],
  Facts: [schema.Facts.shape.items.element],
  Steps: [schema.Steps.shape.items.element],
  Chart: [schema.Chart.shape.series.element],
  Form: [schema.Form.shape.fields.element],
};

const clean = (value: unknown) => (typeof value === "string" ? stripInvisible(value) : value);

// Flatten only the library's data props. Component lists always become children, and the
// clipboard / older readers get the same values in reading order without any program syntax.
function convert(code: string) {
  const root = parseOpenUiProgram(code);
  if (root?.typeName !== "Card") return null;
  const lines: string[] = [];
  function visit(node: unknown, parent?: HubOpenUiComponentName): ReaderBlock {
    if (!isElementNode(node) || node.partial || !Object.hasOwn(HUB_OPENUI_PROPS, node.typeName)) {
      throw new Error("Invalid reader component");
    }
    const kind = node.typeName as HubOpenUiComponentName;
    if (parent && !childTypes[parent]?.includes(schema[kind])) {
      throw new Error("Unexpected reader child");
    }
    const props = Object.fromEntries(
      Object.entries(node.props)
        .filter(([, value]) => value != null)
        .map(([key, value]) => [key, clean(value)]),
    );
    const omitted: string[] = [];
    function limit<T>(items: readonly T[], max: number, unit: string) {
      if (items.length > max) omitted.push(`${items.length - max} more ${unit}`);
      return items.slice(0, max);
    }
    function block(data: Record<string, unknown>, children?: ReaderBlock[]): ReaderBlock {
      if (omitted.length) {
        data.omitted = omitted.join(", ");
        lines.push(String(data.omitted));
      }
      return { kind, props: data, ...(children && { children }) };
    }
    function children(items: unknown, max = OPENUI_MAX_LIST_ITEMS, unit = "items") {
      if (!Array.isArray(items)) throw new Error("Expected children");
      return limit(items, max, unit).map((item) => visit(item, kind));
    }
    switch (kind) {
      case "Card":
      case "Tab": {
        const heading = z
          .string()
          .optional()
          .parse(kind === "Card" ? props.title : props.label);
        if (heading) lines.push(heading);
        return block(
          heading ? { [kind === "Card" ? "title" : "label"]: heading } : {},
          children(props.children),
        );
      }
      case "Text":
      case "Code":
      case "Callout": {
        const data = schema[kind].parse(props);
        if ("title" in data && data.title) lines.push(data.title);
        lines.push(data.text);
        return block(data);
      }
      case "List": {
        const { items, ordered } = schema.List.parse(props);
        const shown = limit(items, OPENUI_MAX_LIST_ITEMS, "items").map(stripInvisible);
        shown.forEach((item, i) => lines.push(`${ordered ? i + 1 + "." : "•"} ${item}`));
        return block({ items: shown, ordered: !!ordered });
      }
      case "Table": {
        const data = schema.Table.parse(props);
        const columns = limit(data.columns, OPENUI_MAX_TABLE_COLUMNS, "columns").map(
          stripInvisible,
        );
        const rows = limit(data.rows, OPENUI_MAX_TABLE_ROWS, "rows").map((row) =>
          columns.map((_, i) => stripInvisible(String(row[i] ?? ""))),
        );
        for (const row of [columns, ...rows]) lines.push(row.join("\t"));
        return block({ columns, rows });
      }
      case "Facts":
      case "Steps":
        return block({}, children(props.items));
      case "Tabs":
        return block({}, children(props.items, OPENUI_MAX_TABS, "tabs"));
      case "Fact": {
        const data = schema.Fact.parse(props);
        lines.push(`${data.label}: ${data.value}`);
        return block(data);
      }
      case "Step": {
        const data = schema.Step.parse(props);
        lines.push([data.status, data.title, data.detail].filter(Boolean).join(" · "));
        return block(data);
      }
      case "Chart": {
        const { kind: chartKind, labels, title } = schema.Chart.parse({ ...props, series: [] });
        const shown = limit(labels, CHART_MAX_POINTS, "labels").map(stripInvisible);
        if (title) lines.push(title);
        lines.push(shown.join("\t"));
        return block(
          { kind: chartKind, labels: shown, ...(title && { title }) },
          children(props.series, CHART_MAX_SERIES, "series"),
        );
      }
      case "Series": {
        const { name, values } = schema.Series.parse(props);
        const shown = limit(values, CHART_MAX_POINTS, "points");
        lines.push([name, ...shown].join("\t"));
        return block({ name, values: shown });
      }
      case "Button": {
        const data = button(z.string().parse(props.label), props.action);
        lines.push(data.url !== undefined ? `${data.label} · ${new URL(data.url).host}` : data.say);
        return block(data);
      }
      case "Form": {
        const { name, submitLabel } = schema.Form.parse({ ...props, fields: [] });
        lines.push(name);
        return block({ name, ...(submitLabel && { submitLabel }) }, children(props.fields));
      }
      case "Field": {
        const data = schema.Field.parse(props);
        if (data.options)
          data.options = limit(data.options, OPENUI_MAX_LIST_ITEMS, "options").map(stripInvisible);
        lines.push([data.label, ...(data.options ?? [])].join(" · "));
        return block(data);
      }
    }
  }
  try {
    const block = visit(root);
    const text = lines.join("\n").trim();
    return text ? { block, text } : null;
  } catch {
    return null;
  }
}

export function openUiReaderAnswer(text: string, enabled: boolean, title: string): ReaderAnswer {
  const lines = text.split("\n");
  const blocks: ReaderBlock[] = [];
  const plain: string[] = [];
  let offset = 0;
  let leadIn = "";
  function prose(end: number) {
    const part = stripInvisible(lines.slice(offset, end).join("\n")).trim();
    if (!part) return;
    plain.push(part);
    if (!blocks.length) leadIn = plain.join("\n\n");
    else blocks.push({ kind: "Text", props: { text: part } });
  }
  for (const { start, end, code } of openUiFences(lines)) {
    prose(start);
    offset = end;
    const card = enabled && code !== null ? convert(code) : null;
    if (card) {
      blocks.push(card.block);
      plain.push(card.text);
    }
  }
  if (!offset) return { text };
  prose(lines.length);
  return {
    text: plain.join("\n\n") || stripInvisible(title),
    ...(blocks.length && { leadIn, blocks }),
  };
}
