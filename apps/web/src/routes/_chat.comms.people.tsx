import { createFileRoute } from "@tanstack/react-router";

import { CommsPeopleTab } from "../components/comms/CommsTabs";

export const Route = createFileRoute("/_chat/comms/people")({
  component: CommsPeopleTab,
});
