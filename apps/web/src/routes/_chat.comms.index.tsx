import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/comms/")({
  beforeLoad: () => {
    throw redirect({ to: "/comms/chat", replace: true });
  },
});
