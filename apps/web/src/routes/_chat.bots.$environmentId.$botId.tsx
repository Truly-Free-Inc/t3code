import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { BotHubPage } from "../components/bots/BotHubPage";
import { parseBotDrawerSection, type BotDrawerSection } from "../components/bots/botPresentation";

export const Route = createFileRoute("/_chat/bots/$environmentId/$botId")({
  validateSearch: (search: Record<string, unknown>): { readonly tab?: BotDrawerSection } => {
    const parsed = parseBotDrawerSection(search.tab);
    return parsed === null ? {} : { tab: parsed };
  },
  component: BotHubRouteComponent,
});

function BotHubRouteComponent() {
  const { environmentId, botId } = Route.useParams();
  const { tab } = Route.useSearch();
  return (
    <BotHubPage
      environmentId={environmentId as EnvironmentId}
      botId={botId as BotId}
      drawerSection={parseBotDrawerSection(tab)}
    />
  );
}
