import { createFileRoute, redirect } from "@tanstack/react-router";

/** Team Relay chat moved to Comms; old links keep their conversation. */
export const Route = createFileRoute("/_chat/team-relay")({
  validateSearch: (search: Record<string, unknown>): { c?: string } =>
    typeof search.c === "string" ? { c: search.c } : {},
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/comms/chat", search, replace: true });
  },
});
