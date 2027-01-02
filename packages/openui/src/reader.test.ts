import { describe, expect, it, vi } from "vite-plus/test";
import { HUB_OPENUI_COMPONENT_NAMES } from "./library.ts";
import { openUiReaderAnswer, type ReaderBlock } from "./reader.ts";

const answer = (code: string, enabled = true) =>
  openUiReaderAnswer("Ready.\n\n```openui-lang\n" + code + "\n```", enabled, "Status");

describe("Tandem reader", () => {
  it("projects the entire library to JSON and a readable copy, without fetching resources", () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
    try {
      const result = answer(`root = Card([facts, steps, tbl, plot, tabs, form, go, retry], "Build")
facts = Facts([Fact("Env", "Prod", "info")])
steps = Steps([Step("Tests", null, "done")])
tbl = Table(["Task", "Time"], [["Lint", 12], ["Deploy", null]])
plot = Chart("line", ["Mon", "Tue"], [Series("Jobs", [3, -1])])
tabs = Tabs([Tab("Notes", [Text("Hello"), List(["Item"], true), Callout("ok","success"), Code("<img src=x>")])])
form = Form("Plan", [Field("choice", "Region", "select", ["EU","US"],true)], "Choose")
go = Button("Docs", @OpenUrl("HTTPS://Example.com:8443/docs"))
retry = Button("Retry", @ToAssistant("Retry tests", {"secret":true}))`);
      function kinds(block: ReaderBlock): string[] {
        return [block.kind, ...(block.children ?? []).flatMap(kinds)];
      }
      expect(new Set(result.blocks?.flatMap(kinds))).toEqual(new Set(HUB_OPENUI_COMPONENT_NAMES));
      expect(result.leadIn).toBe("Ready.");
      expect(result.text).toContain("Lint\t12");
      expect(result.text).toContain("Retry tests");
      expect(result.text).not.toMatch(/openui|@|secret/);
      const children = result.blocks?.[0]?.children;
      expect(children?.at(-2)?.props).toEqual({
        label: "Docs",
        url: "https://example.com:8443/docs",
      });
      expect(children?.at(-1)?.props).toEqual({ label: "Retry", say: "Retry tests" });
      expect(JSON.stringify(result.blocks)).not.toMatch(/componentId|mappedProps|secret/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("keeps prose in order across multiple programs and rejects data calls without a request", () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
    try {
      const text =
        'Start\n~~~openui-lang\nroot=Card([Text("A")])\n~~~\nMiddle\n~~~openui\nroot=Card([Text("B")])\n~~~\nEnd';
      const result = openUiReaderAnswer(text, true, "Example");
      expect(result.text).toBe("Start\n\nA\n\nMiddle\n\nB\n\nEnd");
      expect(result.blocks?.map((b) => b.kind)).toEqual(["Card", "Text", "Card", "Text"]);
      for (const call of ["Query", "Mutation"]) {
        expect(answer('root=Card([Text("A")])\napi=' + call + '("https://example.org")')).toEqual({
          text: "Ready.",
        });
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("keeps plain markdown and unrelated code fences intact", () => {
    const text = "## Notes\n\n~~~~md\n```openui-lang\nroot=Card([])\n```\n~~~~";
    expect(openUiReaderAnswer(text, true, "Notes")).toEqual({ text });
    expect(
      openUiReaderAnswer('~~~openui\nroot=Card([Text("Hi")])\n~~~\nAfter', true, "Title").text,
    ).toBe("Hi\n\nAfter");
  });
  it.each([
    "file:///private/notes",
    "javascript:alert(1)",
    "data:text/html,test",
    "//host",
    "https://foo\u202ebar.com",
  ])("never forwards %s", (url) => {
    const result = answer(`root=Card([Button("More", @OpenUrl("${url}"))])`);
    expect(result.blocks?.[0]?.children?.[0]?.props).toEqual({ label: "More", say: "More" });
  });
  it("strips control, bidi and tag characters from nested data, hints and copy", () => {
    const dirty = "a\u202e\u200b\u0001\u{e0020}b";
    const result = answer(
      `root=Card([List(["${dirty}"]), Table(["${dirty}"],[["${dirty}"]]), Button("Say",@ToAssistant("${dirty}"))],"${dirty}")`,
    );
    expect(result.text).toContain("ab");
    expect(JSON.stringify(result)).not.toMatch(/\p{Cf}|\\u0001/u);
  });
  it("omits broken or disabled programs without leaking their source", () => {
    expect(answer('root=Card([Text("hi")])', false)).toEqual({ text: "Ready." });
    expect(openUiReaderAnswer("```openui-lang\nbroken", true, "Summary")).toEqual({
      text: "Summary",
    });
    for (const code of [
      "root=Card([",
      "root=Card([Unknown(1)])",
      'root=Card([Facts([Button("Wrong parent")])])',
      'root=Card([Card([Text("Nested root")])])',
      'root=Card([a])\na=Query("x")',
      "root=Card([Text(a)])\na=b\nb=a",
      "root=Card([Text(" + "[".repeat(25) + "0" + "]".repeat(25) + ")])",
      "root=Card([Text(a16)])\na0=[]\n" +
        Array.from({ length: 16 }, (_, i) => `a${i + 1}=[a${i},a${i}]`).join("\n"),
    ]) {
      expect(answer(code)).toEqual({ text: "Ready." });
    }
  });
  it.each([
    ["List([", '"a"', "])", 200],
    ["Tabs([", 'Tab("a",[Text("a")])', "])", 20],
    ["Table([", '"c"', "],[])", 30],
    ['Table(["a"],[', '["a"]', "])", 200],
  ] as const)("caps %s and discloses omissions", (start, item, end, max) => {
    const child = answer(
      "root=Card([" + start + Array.from({ length: max + 2 }, () => item).join(",") + end + "])",
    ).blocks?.[0]?.children?.[0];
    expect(child?.props.omitted).toContain("2 more");
    expect(
      child?.children ??
        child?.props.items ??
        (max === 30 ? child?.props.columns : child?.props.rows),
    ).toHaveLength(max);
  });
});
