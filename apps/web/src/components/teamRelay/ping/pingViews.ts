import type { PingFeature } from "@t3tools/contracts/pingFeatures";
import type { LinkProps } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";

/** A page of its own in Ping, listed above the conversations while its flag is on. */
interface PingView {
  readonly id: string;
  readonly feature: PingFeature;
  readonly icon: LucideIcon;
  /** A `msg()` string. */
  readonly label: string;
  /** Its route under `/ping`. */
  readonly to: NonNullable<LinkProps["to"]>;
}

/** In sidebar order. A view's package adds its entry here with its route file. */
export const PING_VIEWS: ReadonlyArray<PingView> = [];
