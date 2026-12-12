import { createFileRoute } from "@tanstack/react-router";

import { CommsChatTab } from "../components/comms/CommsTabs";

export const Route = createFileRoute("/_chat/messaging/chat")({
  validateSearch: (search: Record<string, unknown>): { c?: string } =>
    typeof search.c === "string" ? { c: search.c } : {},
  component: CommsChatTab,
});
