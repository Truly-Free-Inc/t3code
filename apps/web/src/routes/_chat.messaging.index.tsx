import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/messaging/")({
  beforeLoad: () => {
    throw redirect({ to: "/messaging/chat", replace: true });
  },
});
