import { describe, expect, it } from "vite-plus/test";

import {
  excerptAround,
  highlightParts,
  plainSnippet,
} from "@t3tools/client-runtime/state/ping-search";

describe("plainSnippet", () => {
  it("strips emphasis, code, headings, lists, quotes and links into one line", () => {
    expect(
      plainSnippet(
        [
          "# **Messaging v3 crit checklist**",
          "- Spacing follows the `4px` grid",
          "1. Every _state_ has ~~one~~ a [dark-mode shot](https://example.com/x)",
          "> quoted *line*",
          "- [x] done",
        ].join("\n"),
      ),
    ).toBe(
      "Messaging v3 crit checklist · Spacing follows the 4px grid · Every state has one a dark-mode shot · quoted line · done",
    );
  });

  it("keeps a code block's text without its fences", () => {
    expect(plainSnippet("Try this:\n```css\n.toolbar { opacity: 1; }\n```\nthanks")).toBe(
      "Try this: .toolbar { opacity: 1; } thanks",
    );
  });

  it("joins plain wrapped lines with a space", () => {
    expect(plainSnippet("first line\nsecond line\n\nnew paragraph")).toBe(
      "first line second line new paragraph",
    );
  });

  it("leaves snake_case, math and lone markers alone", () => {
    expect(plainSnippet("set max_width_px to 2 * 3 * 4 and keep #design")).toBe(
      "set max_width_px to 2 * 3 * 4 and keep #design",
    );
  });

  it("turns images into their alt text and autolinks into the address", () => {
    expect(plainSnippet("![spec cover](https://x.test/a.png) see <https://x.test>")).toBe(
      "spec cover see https://x.test",
    );
  });
});

describe("highlightParts", () => {
  it("marks every match of every query word, ignoring case", () => {
    expect(highlightParts("Crit at 2pm, the crit room", "crit")).toEqual([
      { text: "Crit", match: true },
      { text: " at 2pm, the ", match: false },
      { text: "crit", match: true },
      { text: " room", match: false },
    ]);
    expect(highlightParts("empty-state copy before crit", "crit copy")).toEqual([
      { text: "empty-state ", match: false },
      { text: "copy", match: true },
      { text: " before ", match: false },
      { text: "crit", match: true },
    ]);
  });

  it("treats regex characters in the query literally", () => {
    expect(highlightParts("costs $5 (approx.)", "(approx.)")).toEqual([
      { text: "costs $5 ", match: false },
      { text: "(approx.)", match: true },
    ]);
  });

  it("returns the text unmarked for an empty query", () => {
    expect(highlightParts("hello", "  ")).toEqual([{ text: "hello", match: false }]);
  });
});

describe("excerptAround", () => {
  it("starts a few words before a match that sits deep in the text", () => {
    const text = `${"word ".repeat(30)}the crit is at two`;
    const excerpt = excerptAround(text, "crit", 20, 100);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt.endsWith("the crit is at two")).toBe(true);
    expect(excerpt.indexOf("crit")).toBeLessThanOrEqual(24);
  });

  it("keeps the start when the match already shows in the first lines", () => {
    expect(excerptAround("Crit starting in the usual room", "crit")).toBe(
      "Crit starting in the usual room",
    );
    const text = `@Maya Okafor can you take a look at the empty-state copy before crit? Thanks`;
    expect(excerptAround(text, "crit")).toBe(text);
  });
});
