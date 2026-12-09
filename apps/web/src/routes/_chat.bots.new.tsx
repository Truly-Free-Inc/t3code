import { createFileRoute } from "@tanstack/react-router";

import { BotCreatePage } from "../components/bots/BotsWorkspace";

export const Route = createFileRoute("/_chat/bots/new")({
  component: BotCreatePage,
});
