import type { PingFeature } from "@t3tools/contracts/pingFeatures";
import type { ServerConfig } from "@t3tools/contracts/server";

/** Whether a Ping feature is on, on the computer this config came from. */
export function isPingFeatureOn(
  config: Pick<ServerConfig, "settings"> | null | undefined,
  feature: PingFeature,
): boolean {
  return config?.settings?.pingFeatures?.[feature] === true;
}
