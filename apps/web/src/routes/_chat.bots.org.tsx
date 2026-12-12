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
  validateSearch: (search: Record<string, unknown>): { tab?: "approvals" } =>
    search.tab === "approvals" ? { tab: "approvals" } : {},
  component: OrgBotsRoute,
});
