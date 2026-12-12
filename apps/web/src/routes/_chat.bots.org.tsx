import { createFileRoute } from "@tanstack/react-router";

import { OrgBotsPage } from "../components/comms/CommsPage";
import { CommsBotsTab } from "../components/comms/CommsTabs";

function OrgBotsRoute() {
  return (
    <OrgBotsPage>
      <CommsBotsTab />
    </OrgBotsPage>
  );
}

export const Route = createFileRoute("/_chat/bots/org")({
  component: OrgBotsRoute,
});
