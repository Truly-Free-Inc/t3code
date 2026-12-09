import { createFileRoute } from "@tanstack/react-router";

import { BotsIndexPage } from "../components/bots/BotsWorkspace";

export const Route = createFileRoute("/_chat/bots/")({
  component: BotsIndexPage,
});
