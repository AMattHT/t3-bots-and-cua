import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { Endpoint, T3Bot } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, BotIcon, MonitorIcon, RefreshCwIcon } from "lucide-react";
import { createContext, useEffect, use, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import { SidebarInset, useSidebar } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { commands, queries } from "./state";
import { Choice, ErrorText } from "./Controls";

interface Catalog {
  environmentId: EnvironmentId;
  bots: readonly T3Bot[];
  endpoints: readonly Endpoint[];
  canEdit: boolean;
  canOperate: boolean;
  terminalRead: boolean;
  botRead: boolean;
  refresh: () => void;
}
const CatalogContext = createContext<Catalog | null>(null);

export function useCatalog() {
  const catalog = use(CatalogContext);
  if (!catalog) throw new Error("Missing T3-Bot catalog");
  return catalog;
}

export function Workspace({
  page,
  env,
  children,
}: {
  page: "/bots" | "/endpoints";
  env: string | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const back = useNavigateToMainApp();
  const { environments } = useEnvironments();
  const ids = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const connected = environments.filter((e) => ids.includes(e.environmentId));
  const environmentId =
    connected.find((e) => e.environmentId === (env ?? primary))?.environmentId ??
    (env ? undefined : connected[0]?.environmentId);
  const bots = page === "/bots";
  const sidebar = useSidebar();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- give the bot roster the thread sidebar’s space until departure.
  useEffect(() => {
    const restore = sidebar.open && !sidebar.isMobile;
    if (restore) sidebar.setOpen(false);
    return () => {
      if (restore) sidebar.setOpen(true);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per visit
  }, []);
  return (
    <SidebarInset
      {...workspaceAreaProps(page.slice(1), 1)}
      className="h-dvh min-h-0 overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron} className="text-muted-foreground">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Back`}
            onClick={() =>
              bots
                ? void back()
                : void navigate({
                    to: "/bots",
                    search: environmentId ? { env: environmentId } : {},
                  })
            }
          >
            <ArrowLeftIcon />
          </Button>
          {bots ? <BotIcon className="size-4" /> : <MonitorIcon className="size-4" />}
          <h1 className="truncate text-sm font-semibold">
            {bots ? <T>T3-Bots</T> : <T>Endpoints</T>}
          </h1>
        </div>
        <div className="max-w-[50%]">
          {(connected.length > 1 || !environmentId) && (
            <Choice
              compact
              label={gt`Environment`}
              value={environmentId ?? env ?? ""}
              items={connected.map((e) => [e.environmentId, e.label] as const)}
              onChange={(next) => void navigate({ to: page, search: { env: next }, replace: true })}
            />
          )}
        </div>
      </WorkspacePageHeader>
      {environmentId ? (
        <CatalogProvider key={environmentId} environmentId={environmentId}>
          {children}
        </CatalogProvider>
      ) : (
        <div className="p-8 text-sm text-muted-foreground">
          <T>Connect to an environment to continue.</T>
        </div>
      )}
    </SidebarInset>
  );
}

function CatalogProvider({
  environmentId,
  children,
}: {
  environmentId: EnvironmentId;
  children: ReactNode;
}) {
  const terminalRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const botRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canEdit = useAtomValue(commands.botUpdate.permissionAtom(environmentId));
  const canOperate = useAtomValue(commands.terminalExecute.permissionAtom(environmentId));
  const target = { environmentId, input: {} };
  const bots = useEnvironmentQuery(botRead ? queries.botList(target) : null);
  const endpoints = useEnvironmentQuery(terminalRead ? queries.endpointList(target) : null);
  const refresh = () => {
    bots.refresh();
    endpoints.refresh();
  };
  const error = bots.error ?? endpoints.error;
  return (
    <CatalogContext
      value={{
        environmentId,
        bots: bots.data ?? [],
        endpoints: endpoints.data ?? [],
        canEdit,
        canOperate,
        terminalRead,
        botRead,
        refresh,
      }}
    >
      {error && (
        <div className="flex items-center gap-2 p-3">
          <ErrorText error={error} />
          <Button size="sm" variant="outline" onClick={refresh}>
            <RefreshCwIcon />
            <T>Retry</T>
          </Button>
        </div>
      )}
      <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden text-sm">
        {(!bots.data && bots.isPending) || (!endpoints.data && endpoints.isPending) ? (
          <p role="status" className="p-6 text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : (
          children
        )}
      </div>
    </CatalogContext>
  );
}
