import { createFileRoute } from "@tanstack/react-router";
import { BotsPage } from "../t3bot/BotsPage";

export const Route = createFileRoute("/_chat/bots")({
  validateSearch: (raw): { env?: string } =>
    typeof raw.env === "string" && raw.env.trim() ? { env: raw.env } : {},
  component: BotsPage,
});
