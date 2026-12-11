import { createFileRoute } from "@tanstack/react-router";

import { BotComputerPage } from "../components/bots/BotComputerTab";

export const Route = createFileRoute("/_chat/bots/trusphere/$botId/computer")({
  component: BotComputerRouteComponent,
});

function BotComputerRouteComponent() {
  const { botId } = Route.useParams();
  return <BotComputerPage trusphereBotId={botId} />;
}
