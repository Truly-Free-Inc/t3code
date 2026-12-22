import { studioApp, studioAppBasePath } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_STUDIO_FRAME_STATE,
  studioCapabilityGaps,
  studioFramePhase,
  studioFrameUrl,
  studioHostStatus,
} from "./studioPanelModel";

describe("studioFrameUrl", () => {
  it("adds the hub origin and the app's bare flags", () => {
    const figcraft = studioApp("figcraft");
    expect(
      studioFrameUrl({
        httpBaseUrl: "https://hub.example.ts.net:3773",
        basePath: studioAppBasePath(figcraft),
        hubOrigin: "https://app.t3.codes",
        urlFlags: figcraft.urlFlags,
      }),
    ).toBe(
      "https://hub.example.ts.net:3773/api/studio/apps/figcraft/0.21.0/index.html?hub=https%3A%2F%2Fapp.t3.codes&control",
    );
  });

  it("keeps a base URL's own path prefix out of the app path", () => {
    expect(
      studioFrameUrl({
        httpBaseUrl: "http://localhost:5733/some/prefix/",
        basePath: "/api/studio/apps/vectorcraft/0.27.0/",
        hubOrigin: "http://localhost:5733",
      }),
    ).toBe(
      "http://localhost:5733/api/studio/apps/vectorcraft/0.27.0/index.html?hub=http%3A%2F%2Flocalhost%3A5733",
    );
  });
});

describe("studioFramePhase", () => {
  it("loads until the app or its page says it is up", () => {
    expect(studioFramePhase(INITIAL_STUDIO_FRAME_STATE)).toBe("loading");
    expect(studioFramePhase({ ...INITIAL_STUDIO_FRAME_STATE, loaded: true })).toBe("running");
    expect(studioFramePhase({ ...INITIAL_STUDIO_FRAME_STATE, api: false })).toBe("running");
  });

  it("fails only on a failure before the app is ready", () => {
    expect(studioFramePhase({ ...INITIAL_STUDIO_FRAME_STATE, failure: "boom" })).toBe("failed");
    expect(studioFramePhase({ ...INITIAL_STUDIO_FRAME_STATE, ready: true, failure: "boom" })).toBe(
      "running",
    );
  });
});

describe("studioCapabilityGaps", () => {
  it("reports nothing before the app has answered", () => {
    expect(studioCapabilityGaps(INITIAL_STUDIO_FRAME_STATE)).toEqual({ files: false, api: false });
  });

  it("reports a missing host bridge only once it has had time to appear", () => {
    const answered = { ...INITIAL_STUDIO_FRAME_STATE, api: true };
    expect(studioCapabilityGaps(answered).files).toBe(false);
    expect(studioCapabilityGaps({ ...answered, filesSettled: true }).files).toBe(true);
    expect(studioCapabilityGaps({ ...answered, filesSettled: true, ready: true }).files).toBe(
      false,
    );
  });

  it("reports a missing page API when the watch gives up", () => {
    expect(studioCapabilityGaps({ ...INITIAL_STUDIO_FRAME_STATE, api: false }).api).toBe(true);
  });
});

describe("studioHostStatus", () => {
  it("reports files from ready and agent control from the API answer", () => {
    expect(
      studioHostStatus({
        focused: true,
        threadId: "thread-1",
        appId: "soundcraft",
        documentPath: "audio/take.wav",
        frame: { ...INITIAL_STUDIO_FRAME_STATE, api: true, dirty: true },
      }),
    ).toEqual({
      open: true,
      focused: true,
      threadId: "thread-1",
      appId: "soundcraft",
      documentPath: "audio/take.wav",
      dirty: true,
      files: false,
      api: true,
    });
  });
});
