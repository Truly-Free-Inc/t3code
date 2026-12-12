import { describe, expect, it } from "vite-plus/test";

import { applyFormat } from "./teamRelayComposerFormat";

const marked = ({ text, start, end }: { text: string; start: number; end: number }) =>
  `${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`;

describe("applyFormat", () => {
  it("wraps the selection and keeps it selected", () => {
    expect(marked(applyFormat("say hi now", 4, 6, "bold"))).toBe("say **[hi]** now");
    expect(marked(applyFormat("say hi now", 4, 6, "italic"))).toBe("say *[hi]* now");
    expect(marked(applyFormat("say hi now", 4, 6, "strike"))).toBe("say ~~[hi]~~ now");
    expect(marked(applyFormat("say hi now", 4, 6, "code"))).toBe("say `[hi]` now");
  });

  it("unwraps a selection that is already formatted, but not bold's stars for italic", () => {
    expect(marked(applyFormat("say **hi** now", 6, 8, "bold"))).toBe("say [hi] now");
    expect(marked(applyFormat("say **hi** now", 6, 8, "italic"))).toBe("say ***[hi]*** now");
  });

  it("puts the caret between markers with nothing selected", () => {
    expect(marked(applyFormat("ab", 1, 1, "bold"))).toBe("a**[]**b");
  });

  it("selects the URL placeholder of a new link", () => {
    expect(marked(applyFormat("see docs", 4, 8, "link"))).toBe("see [docs]([url])");
  });

  it("prefixes every selected line, numbering in order, and toggles back", () => {
    const text = "one\ntwo\nthree";
    expect(applyFormat(text, 1, 6, "bullets").text).toBe("- one\n- two\nthree");
    expect(applyFormat(text, 0, text.length, "numbers").text).toBe("1. one\n2. two\n3. three");
    expect(applyFormat("> a\n> b", 0, 7, "quote").text).toBe("a\nb");
    expect(marked(applyFormat("", 0, 0, "bullets"))).toBe("- []");
  });

  it("fences a code block on its own lines", () => {
    expect(marked(applyFormat("run x now", 4, 5, "codeBlock"))).toBe("run \n```\n[x]\n```\n now");
    expect(applyFormat("x", 0, 1, "codeBlock").text).toBe("```\nx\n```");
  });
});
