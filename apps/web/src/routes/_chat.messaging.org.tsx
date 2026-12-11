import { createFileRoute } from "@tanstack/react-router";

import { CommsOrgTab } from "../components/comms/CommsTabs";

export const Route = createFileRoute("/_chat/messaging/org")({
  component: CommsOrgTab,
});
