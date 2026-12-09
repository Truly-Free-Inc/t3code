import { createFileRoute } from "@tanstack/react-router";

import { CommsBotsTab } from "../components/comms/CommsTabs";

export const Route = createFileRoute("/_chat/comms/bots")({
  component: CommsBotsTab,
});
