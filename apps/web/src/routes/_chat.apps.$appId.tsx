import { createFileRoute } from "@tanstack/react-router";

import { CompanyAppPage } from "../components/hub/companyApps/CompanyAppPage";

function CompanyAppRoute() {
  const { appId } = Route.useParams();
  return <CompanyAppPage appId={appId} />;
}

export const Route = createFileRoute("/_chat/apps/$appId")({
  component: CompanyAppRoute,
});
