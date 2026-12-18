import { EndpointCreateInput } from "@t3tools/t3bot-contracts/index";
import * as Schema from "effect/Schema";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  Endpoint,
  EndpointConnectionConfig,
  EndpointId,
  EndpointShell,
  EndpointTransport,
} from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { MonitorIcon, PlusIcon, RadioIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useConnectedEnvironmentIds, useEnvironments } from "../state/environments";
import {
  StatusLabel,
  Choice,
  confirmDelete,
  Editor,
  Empty,
  ErrorText,
  Field,
  lines,
  ToggleField,
  useShells,
} from "./Controls";
import {
  buildComputerChoices,
  environmentToEndpointInput,
  findEndpointForEnvironment,
  isVirtualEnvChoice,
  virtualEnvId,
} from "./environments";
import { commands, useActions } from "./state";
import { useCatalog, Workspace } from "./Workspace";

export function EndpointsPage() {
  const { env } = useSearch({ from: "/_chat/endpoints" });
  return (
    <Workspace env={env} page="/endpoints">
      <EndpointList />
    </Workspace>
  );
}

export function EndpointChoice({
  value,
  onChange,
  disabled = false,
  compact = false,
  allowed,
}: {
  value: EndpointId | null;
  onChange: (value: EndpointId | null) => void;
  disabled?: boolean;
  compact?: boolean;
  allowed?: readonly EndpointId[];
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, endpoints, refresh } = useCatalog();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const { run, busy, error } = useActions(environmentId);
  const choices = buildComputerChoices({
    catalogEnvironmentId: environmentId,
    endpoints,
    environments,
    connectedIds,
    allowed,
    offlineSuffix: gt`offline`,
  });
  return (
    <div className="grid gap-1.5">
      <Choice<string>
        label={allowed ? gt`Endpoint override` : gt`Computer`}
        compact={compact}
        disabled={disabled || busy}
        value={value ?? ""}
        items={[["", allowed ? gt`Bot default` : gt`Unassigned`], ...choices]}
        onChange={(next) => {
          if (!next) {
            onChange(null);
            return;
          }
          if (!isVirtualEnvChoice(next)) {
            onChange(next as EndpointId);
            return;
          }
          const envId = virtualEnvId(next);
          const env = environments.find((item) => item.environmentId === envId);
          if (!env) return;
          void run(commands.endpointCreate, environmentToEndpointInput(env), (created) => {
            refresh();
            onChange(created.id);
          });
        }}
      />
      {!compact && !allowed && (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            onClick={() => void navigate({ to: "/endpoints", search: { env: environmentId } })}
          >
            <T>Add custom machine (SSH / Agent)…</T>
          </Button>
        </div>
      )}
      <ErrorText error={error} />
    </div>
  );
}

export function Health({ endpoint, short = false }: { endpoint: Endpoint; short?: boolean }) {
  const gt = useGT();
  const status = endpoint.health.status;
  const labels = {
    unknown: gt`Not probed`,
    online: gt`Online`,
    offline: gt`Offline`,
    degraded: gt`Degraded`,
  };
  return (
    <Badge
      variant={
        status === "online"
          ? "success"
          : status === "offline"
            ? "error"
            : status === "degraded"
              ? "warning"
              : "secondary"
      }
      aria-label={labels[status]}
    >
      <span className="size-1.5 rounded-full bg-current" />
      <span className="max-w-32 truncate">{short ? endpoint.name : labels[status]}</span>
    </Badge>
  );
}

export function EndpointFacts({ endpoint }: { endpoint: Endpoint }) {
  const c = endpoint.capabilities;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Health endpoint={endpoint} />
      <span>
        {endpoint.os} / {endpoint.arch}
      </span>
      {c.shells.map((shell) => (
        <Badge variant="outline" key={shell}>
          {shell}
        </Badge>
      ))}
      <Badge variant={c.cuaAvailable ? "success" : "outline"}>
        {c.cuaAvailable ? (
          <T>CUA ready</T>
        ) : endpoint.health.status === "unknown" ? (
          <T>CUA untested</T>
        ) : (
          <T>CUA unavailable</T>
        )}
      </Badge>
      {c.cuaBackend && <span>{c.cuaBackend}</span>}
    </div>
  );
}

export function Probe({ endpoint }: { endpoint: Endpoint }) {
  const { environmentId, refresh, canOperate } = useCatalog();
  const { run, busy, error } = useActions(environmentId);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={!canOperate || busy}
        onClick={() => void run(commands.endpointProbe, { endpointId: endpoint.id }, refresh)}
      >
        <RadioIcon />
        {busy ? <T>Probing…</T> : <T>Probe</T>}
      </Button>
      <ErrorText error={error} />
    </>
  );
}

function EndpointList() {
  const gt = useGT();
  const { endpoints, bots, environmentId, refresh, canOperate, terminalRead, botRead } =
    useCatalog();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const { run, error, busy } = useActions(environmentId);
  const [editor, setEditor] = useState<Endpoint | "new" | null>(null);
  if (!terminalRead)
    return (
      <Empty>
        <T>Terminal read access is required to view endpoints.</T>
      </Empty>
    );
  const connectedSet = new Set(connectedIds);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto grid max-w-3xl gap-6 p-4 @2xl:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">
              <T>Assigned endpoints</T>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              <T>
                Bots and CUA pull automatically from your connected T3 Code environments, or custom
                endpoints below.
              </T>
            </p>
          </div>
          <Button size="sm-pill" disabled={!canOperate} onClick={() => setEditor("new")}>
            <PlusIcon />
            <T>New endpoint</T>
          </Button>
        </div>
        <ErrorText error={error} />
        {environments.length > 0 && (
          <section className="grid gap-3">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              <T>T3 Code environments</T>
            </h3>
            {environments.map((env) => {
              const online = connectedSet.has(env.environmentId);
              const existing = findEndpointForEnvironment(
                endpoints,
                environmentId,
                env.environmentId,
              );
              const platform = env.serverConfig?.environment.platform.os ?? "unknown";
              const arch = env.serverConfig?.environment.platform.arch ?? "unknown";
              const version = env.serverConfig?.environment.serverVersion;
              return (
                <article
                  key={env.environmentId}
                  className="flex flex-wrap items-center gap-4 rounded-2xl bg-muted/50 p-4"
                >
                  <div className="grid min-w-0 flex-1 basis-64 gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                      <h4 className="truncate font-medium">{env.label}</h4>
                      <Badge variant={online ? "success" : "secondary"}>
                        {online ? <T>Connected</T> : <T>Offline</T>}
                      </Badge>
                      {env.environmentId === environmentId && (
                        <Badge variant="outline">
                          <T>Current</T>
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        {platform} / {arch}
                      </span>
                      {version && <span>v{version}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {existing ? (
                      <Badge variant="outline">
                        <T>Available for CUA</T>
                      </Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canOperate || busy}
                        onClick={() =>
                          void run(
                            commands.endpointCreate,
                            environmentToEndpointInput(env),
                            refresh,
                          )
                        }
                      >
                        <PlusIcon />
                        <T>Add to bots</T>
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
        {!endpoints.length && (
          <Empty>
            <T>Add an endpoint to get started.</T>
          </Empty>
        )}
        <div className="grid gap-3">
          {endpoints.map((endpoint) => {
            const assigned = bots.filter(
              (b) => b.assignedEndpointId === endpoint.id || b.endpointIds?.includes(endpoint.id),
            );
            const count = assigned.length;
            const name = endpoint.name;
            return (
              <article
                className="flex flex-wrap items-center gap-4 rounded-2xl bg-muted/50 p-5"
                key={endpoint.id}
              >
                <div className="grid min-w-0 flex-1 basis-72 gap-2">
                  <div className="flex items-center gap-2">
                    <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                    <h3 className="truncate font-medium">{name}</h3>
                    <Badge variant="secondary">
                      <StatusLabel value={endpoint.connection.transport} />
                    </Badge>
                  </div>
                  <EndpointFacts endpoint={endpoint} />
                  {botRead && (
                    <span className="text-xs text-muted-foreground">{gt`Assigned bots · ${{ count }}`}</span>
                  )}
                  <ErrorText error={endpoint.health.error} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Probe endpoint={endpoint} />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canOperate}
                    onClick={() => setEditor(endpoint)}
                  >
                    <T>Edit</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost-destructive"
                    disabled={!canOperate || busy}
                    onClick={async () => {
                      if (
                        await confirmDelete(
                          gt`Delete ${{ name }}? This removes it from all assigned bots.`,
                        )
                      )
                        await run(commands.endpointDelete, { endpointId: endpoint.id }, refresh);
                    }}
                  >
                    <T>Delete</T>
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
      {editor && (
        <EndpointEditor
          endpoint={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
}

const validInput = Schema.is(EndpointCreateInput);
function EndpointEditor({
  endpoint,
  onClose,
}: {
  endpoint: Endpoint | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, canOperate, refresh } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const shells = useShells();
  const c = endpoint?.connection;
  const p = endpoint?.policy;
  const ssh = c?.transport === "ssh" ? c : undefined;
  const agent = c?.transport === "remote-agent" ? c : undefined;
  const [transport, setTransport] = useState<EndpointTransport>(c?.transport ?? "local");
  const [name, setName] = useState(endpoint?.name ?? "");
  const [os, setOs] = useState(endpoint?.os ?? "linux");
  const [arch, setArch] = useState(endpoint?.arch ?? "unknown");
  const [shell, setShell] = useState<EndpointShell>(
    c?.transport === "local" ? (c.defaultShell ?? "auto") : "auto",
  );
  const [host, setHost] = useState(ssh?.host ?? "");
  const [port, setPort] = useState(String(ssh?.port ?? 22));
  const [username, setUsername] = useState(ssh?.username ?? "");
  const [identity, setIdentity] = useState(ssh?.identityFile ?? "");
  const [linked, setLinked] = useState(
    c?.transport === "linked-environment" ? c.environmentId : "",
  );
  const [baseUrl, setBase] = useState(agent?.baseUrl ?? "");
  const [token, setToken] = useState(agent?.authTokenEnvVar ?? "");
  const [tls, setTls] = useState(agent?.tlsVerify ?? true);
  const [kind, setKind] = useState(agent?.agentKind ?? "t3-endpoint");
  const [approvalMode, setApproval] = useState(p?.approvalMode ?? "ask-risky");
  const [validation, setValidation] = useState<string | null>(null);
  const [max, setMax] = useState(String(p?.maxConcurrency ?? 2));
  const [timeout, setTimeoutMs] = useState(String(p?.commandTimeoutMs ?? 60000));
  const [cwd, setCwd] = useState(p?.defaultCwd ?? "");
  const [prefixes, setPrefixes] = useState(p?.allowedCommandPrefixes.join("\n") ?? "");
  const [patterns, setPatterns] = useState(p?.blockedCommandPatterns.join("\n") ?? "");
  function connection(): EndpointConnectionConfig {
    switch (transport) {
      case "local":
        return { transport, defaultShell: shell };
      case "linked-environment":
        return { transport, environmentId: linked.trim() };
      case "ssh":
        return {
          transport,
          host: host.trim(),
          port: Number(port),
          remoteOs: os,
          ...(username ? { username } : {}),
          ...(identity ? { identityFile: identity } : {}),
        };
      case "remote-agent":
        return {
          transport,
          baseUrl: baseUrl.trim(),
          tlsVerify: tls,
          agentKind: kind,
          ...(token ? { authTokenEnvVar: token.trim() } : {}),
        };
    }
  }
  function save() {
    const input: EndpointCreateInput = {
      name: name.trim(),
      os,
      arch,
      connection: connection(),
      policy: {
        approvalMode,
        maxConcurrency: Number(max),
        commandTimeoutMs: Number(timeout),
        ...(cwd ? { defaultCwd: cwd } : {}),
        allowedCommandPrefixes: lines(prefixes),
        blockedCommandPatterns: lines(patterns),
      },
    };
    if (!validInput(input)) {
      setValidation(
        gt`Check the connection fields and command policy limits. For remote agents, enter a base URL without credentials and the name of a token variable.`,
      );
      return;
    }
    setValidation(null);
    const saved = () => {
      refresh();
      onClose();
    };
    if (endpoint) void run(commands.endpointUpdate, { ...input, id: endpoint.id }, saved);
    else void run(commands.endpointCreate, input, saved);
  }
  return (
    <Editor
      title={endpoint ? gt`Edit endpoint` : gt`New endpoint`}
      onClose={onClose}
      onSave={save}
      busy={busy}
      error={validation ?? error}
      disabled={!canOperate || !name.trim()}
    >
      <Field required label={gt`Name`} maxLength={256} value={name} onChange={setName} />
      <Choice
        label={gt`Connection`}
        value={transport}
        onChange={setTransport}
        items={[
          ["local", gt`Local`],
          ["ssh", "SSH"],
          ["linked-environment", gt`Linked environment`],
          ["remote-agent", gt`Remote agent`],
        ]}
      />
      <div className="grid grid-cols-2 items-end gap-3">
        <Choice
          label={gt`Operating system`}
          value={os}
          onChange={setOs}
          items={[
            ["linux", "Linux"],
            ["windows", "Windows"],
            ["macos", "macOS"],
          ]}
        />
        <Choice
          label={gt`Architecture`}
          value={arch}
          onChange={setArch}
          items={[
            ["unknown", gt`Unknown`],
            ["x64", "x64"],
            ["arm64", "arm64"],
          ]}
        />
      </div>
      {transport === "local" && (
        <Choice label={gt`Default shell`} items={shells} value={shell} onChange={setShell} />
      )}
      {transport === "ssh" && (
        <>
          <Field required label={gt`Host`} value={host} onChange={setHost} />
          <div className="grid grid-cols-2 items-end gap-3">
            <Field label={gt`Username`} value={username} onChange={setUsername} />
            <Field required label={gt`Port`} value={port} onChange={setPort} />
          </div>
          <Field label={gt`Identity file on the server`} value={identity} onChange={setIdentity} />
        </>
      )}
      {transport === "linked-environment" && (
        <Field required label={gt`Linked environment ID`} value={linked} onChange={setLinked} />
      )}
      {(transport === "remote-agent" || os === "windows") && (
        <p className="text-xs text-muted-foreground">
          <T>
            For a Windows desktop like RMM-Win11, run the endpoint agent in the interactive user
            session and choose Remote agent.
          </T>
        </p>
      )}
      {transport === "remote-agent" && (
        <>
          <Field required label={gt`Agent base URL`} value={baseUrl} onChange={setBase} />
          <Field
            label={gt`Token environment variable on the server`}
            value={token}
            onChange={setToken}
          />
          <Choice
            label={gt`Agent type`}
            items={[
              ["t3-endpoint", "T3 Endpoint"],
              ["screenrmm", "ScreenRMM"],
              ["custom", gt`Custom`],
            ]}
            value={kind}
            onChange={setKind}
          />
          <ToggleField label={gt`Verify TLS`} checked={tls} onChange={setTls} />
        </>
      )}
      <details className="min-w-0 border-t pt-3">
        <summary className="cursor-pointer font-medium">
          <T>Command policy</T>
        </summary>
        <div className="mt-4 grid gap-4">
          {" "}
          <Choice
            label={gt`Approval mode`}
            value={approvalMode}
            onChange={setApproval}
            items={[
              ["auto", gt`Automatic`],
              ["ask-risky", gt`Ask before risky commands`],
              ["ask-every", gt`Ask every time`],
              ["read-only", gt`Read only`],
            ]}
          />
          <div className="grid grid-cols-2 items-end gap-3">
            <Field required label={gt`Concurrency (1–16)`} value={max} onChange={setMax} />
            <Field
              required
              label={gt`Timeout (1,000–600,000 ms)`}
              value={timeout}
              onChange={setTimeoutMs}
            />
          </div>
          <Field label={gt`Default working directory`} value={cwd} onChange={setCwd} />
          <Field
            multiline
            label={gt`Allowed command prefixes, one per line`}
            value={prefixes}
            onChange={setPrefixes}
          />
          <Field
            multiline
            label={gt`Blocked command patterns, one per line`}
            value={patterns}
            onChange={setPatterns}
          />
        </div>
      </details>
    </Editor>
  );
}
