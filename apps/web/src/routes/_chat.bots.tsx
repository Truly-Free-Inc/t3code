import { createFileRoute } from "@tanstack/react-router";

import { BotsLayout } from "../components/bots/BotsWorkspace";

export const Route = createFileRoute("/_chat/bots")({
  component: BotsLayout,
});
