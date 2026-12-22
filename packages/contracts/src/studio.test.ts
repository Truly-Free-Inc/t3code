import { describe, expect, it } from "vite-plus/test";

import { isStudioWorkspaceRelativePath } from "./studio.ts";

describe("isStudioWorkspaceRelativePath", () => {
  it.each(["assets/logo.svg", "logo.svg", "a/b..c/d.png", "art\\logo.svg"])("takes %s", (path) => {
    expect(isStudioWorkspaceRelativePath(path)).toBe(true);
  });

  it.each([
    "",
    "/etc/logo.svg",
    "\\\\server\\share\\logo.svg",
    "~/Pictures/logo.svg",
    "C:/Users/logo.svg",
    "c:\\logo.svg",
    "../logo.svg",
    "assets/../../logo.svg",
    "assets\\..\\logo.svg",
    "assets/..",
  ])("refuses %s", (path) => {
    expect(isStudioWorkspaceRelativePath(path)).toBe(false);
  });
});
