import { createFileRoute } from "@tanstack/react-router";

import { CommsComplianceTab } from "../components/comms/CommsTabs";

export const Route = createFileRoute("/_chat/messaging/compliance")({
  component: CommsComplianceTab,
});
