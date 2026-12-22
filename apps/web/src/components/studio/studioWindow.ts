import type { EnvironmentId, StudioAppId } from "@t3tools/contracts";

/** Opens the dedicated Studio window on an app. */
export function openStudioWindow(_input: {
  readonly environmentId: EnvironmentId;
  readonly appId: StudioAppId;
}): void {}
