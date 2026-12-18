import { createFileRoute } from "@tanstack/react-router";
import { EndpointsPage } from "../t3bot/EndpointsPage";

export const Route = createFileRoute("/_chat/endpoints")({
  validateSearch: (raw): { env?: string } =>
    typeof raw.env === "string" && raw.env.trim() ? { env: raw.env } : {},
  component: EndpointsPage,
});
