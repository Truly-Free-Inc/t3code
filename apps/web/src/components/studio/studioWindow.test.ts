import { EnvironmentId, STUDIO_APPS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { parseStudioWindowSearch, studioWindowHref } from "./studioWindow";

const environmentId = EnvironmentId.make("env-1");
const appId = STUDIO_APPS[0]!.id;

describe("studio window URL", () => {
  it("reads back what it builds", () => {
    const url = new URL(studioWindowHref({ environmentId, appId }), "http://localhost");
    expect(url.pathname).toBe("/studio");
    expect(parseStudioWindowSearch(Object.fromEntries(url.searchParams))).toEqual({
      environmentId,
      app: appId,
    });
  });

  it("drops an unknown app and rejects a missing environment", () => {
    expect(parseStudioWindowSearch({ environmentId: "env-1", app: "nope" })).toEqual({
      environmentId,
    });
    expect(parseStudioWindowSearch({ app: appId })).toBeNull();
  });
});
