import { useAtomValue } from "@effect/atom-react";
import type {
  Endpoint,
  EndpointCommandRun,
  EndpointShell,
  T3Bot,
} from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { PlayIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useEnvironmentQuery } from "../state/query";
import { StatusLabel, Choice, ErrorText, Field, Section, useShells } from "./Controls";
import type { CuaExecutionTarget } from "./environments";
import { maxOutput } from "./logic";
import { terminalStream } from "./rpc/streams";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function Terminal({
  bot,
  endpoint,
  target,
}: {
  bot: T3Bot;
  endpoint: Endpoint;
  target?: CuaExecutionTarget | undefined;
}) {
  const gt = useGT();
  const catalog = useCatalog();
  const environmentId = target?.environmentId ?? catalog.environmentId;
  const endpointId = target?.endpointId ?? endpoint.id;
  const botId = target ? target.botId : bot.id;
  const canOperate = useAtomValue(commands.terminalExecute.permissionAtom(environmentId));
  const owner = { endpointId, ...(botId ? { botId } : {}) };
  const history = useEnvironmentQuery(
    queries.terminalListRuns({ environmentId, input: { ...owner, limit: 20 } }),
  );
  const stream = useEnvironmentQuery(terminalStream({ environmentId, input: { endpointId } }));
  const { run, error, busy } = useActions(environmentId);
  const cancel = useActions(environmentId);
  const [command, setCommand] = useState("");
  const [cwd, setCwd] = useState("");
  const [shell, setShell] = useState<EndpointShell>("auto");
  const shells = useShells();
  const [selected, select] = useState<string>();
  const [cleared, clear] = useState<{ id: string; seq: number }>();
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const rows = history.data ?? [];
  const current = rows.find((r) => r.id === selected) ?? rows[0];
  const detail = useEnvironmentQuery(
    current && current.status !== "running"
      ? queries.terminalGetRun({ environmentId, input: { runId: current.id } })
      : null,
  );
  const active =
    busy || rows.some((row) => row.status === "running" || row.status === "pending-approval");
  const refresh = history.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- execute returns only after completion and the output stream has no lifecycle events.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(refresh, busy ? 800 : 3000);
    return () => window.clearInterval(timer);
  }, [active, busy, refresh]);
  const chunks = (stream.data ?? []).filter(
    (chunk) =>
      chunk.runId === current?.id &&
      (!cleared || chunk.runId !== cleared.id || chunk.seq > cleared.seq),
  );
  const tail =
    detail.data?.id === current?.id && cleared?.id !== current?.id
      ? detail.data?.outputTail.slice(-maxOutput)
      : "";
  const live = chunks.map((c) => c.data).join("");
  const output = tail && tail.length > live.length ? tail : live;

  function settled(result: EndpointCommandRun) {
    select(result.id);
    refresh();
  }
  const executable = canOperate && !busy && !!command.trim();
  return (
    <div className="grid min-w-0 gap-5">
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!executable) return;
          select(undefined);
          void run(
            commands.terminalExecute,
            { ...owner, command, shell, ...(cwd ? { cwd } : {}) },
            settled,
          );
        }}
      >
        <Field
          mono
          label={gt`Command`}
          value={command}
          onChange={setCommand}
          placeholder={gt`Enter a command`}
          required
          maxLength={65536}
        />
        <div className="flex flex-wrap items-end gap-2">
          <Choice label={gt`Shell`} value={shell} items={shells} onChange={setShell} />
          <div className="min-w-36 flex-1">
            <Field
              mono
              label={gt`Working directory`}
              value={cwd}
              onChange={setCwd}
              placeholder={endpoint.policy.defaultCwd ?? gt`Endpoint default`}
            />
          </div>
          <Button type="submit" disabled={!executable}>
            <PlayIcon />
            {busy ? <T>Running…</T> : <T>Run</T>}
          </Button>
        </div>
      </form>
      <ErrorText error={error ?? cancel.error ?? history.error ?? detail.error ?? stream.error} />
      {current?.status === "pending-approval" && !busy && (
        <div className="grid min-w-0 gap-2 rounded-xl border border-warning/50 bg-warning/10 p-4">
          <h4 className="font-medium">
            <T>Approve this command?</T>
          </h4>
          <pre className="overflow-auto whitespace-pre-wrap text-xs wrap-anywhere">
            {current.command}
          </pre>
          <p className="text-xs">{current.riskReasons.join(" · ")}</p>
          <div className="flex gap-2">
            <Button
              disabled={!canOperate}
              onClick={() => void run(commands.terminalApprove, { runId: current.id }, settled)}
            >
              <T>Approve</T>
            </Button>
            <Button
              variant="destructive-outline"
              disabled={!canOperate}
              onClick={() => void run(commands.terminalDeny, { runId: current.id }, settled)}
            >
              <T>Deny</T>
            </Button>
          </div>
        </div>
      )}
      <section className="min-w-0 overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2">
          <span className="text-xs font-medium">
            <T>Output</T>
          </span>
          {current && (
            <>
              <Badge variant="secondary">
                <StatusLabel value={current.status} />
              </Badge>
              <Badge variant={current.riskLevel === "safe" ? "success" : "warning"}>
                <StatusLabel value={current.riskLevel} />
              </Badge>
              {current.durationMs !== undefined && (
                <span className="text-xs text-muted-foreground">{gt`${{ duration: current.durationMs }} ms`}</span>
              )}
              {current.status === "running" && (
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={!canOperate || cancel.busy}
                  onClick={() =>
                    void cancel.run(commands.terminalCancel, { runId: current.id }, settled)
                  }
                >
                  <T>Cancel</T>
                </Button>
              )}
            </>
          )}
          <div className="ml-auto flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={!output}
              onClick={() => copyToClipboard(output, undefined)}
            >
              {isCopied ? <T>Copied</T> : <T>Copy</T>}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={!current || !output}
              onClick={() => current && clear({ id: current.id, seq: chunks.at(-1)?.seq ?? 0 })}
            >
              <T>Clear</T>
            </Button>
          </div>
        </div>
        <pre
          tabIndex={0}
          className="max-h-80 min-h-36 select-text overflow-auto bg-code p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere"
        >
          {live && live === output
            ? chunks.map((c) => (
                <span
                  key={c.seq}
                  className={c.stream === "stderr" ? "text-destructive-foreground" : undefined}
                >
                  {c.data}
                </span>
              ))
            : output || (
                <span className="text-muted-foreground">
                  <T>No output yet.</T>
                </span>
              )}
        </pre>
      </section>
      <Section
        title={gt`Recent runs`}
        action={
          <Button size="icon-sm" variant="ghost" aria-label={gt`Refresh history`} onClick={refresh}>
            <RefreshCwIcon />
          </Button>
        }
      >
        <div className="grid min-w-0 divide-y">
          {!history.isPending && !rows.length && (
            <p className="text-xs text-muted-foreground">
              <T>Commands you run on this endpoint will appear here.</T>
            </p>
          )}
          {rows.map((row) => (
            <button
              type="button"
              key={row.id}
              aria-pressed={row.id === current?.id}
              onClick={() => select(row.id)}
              className="flex min-w-0 items-center gap-3 px-2 py-2.5 text-left hover:bg-muted aria-pressed:bg-accent"
            >
              <code className="flex-1 truncate text-xs">{row.command}</code>
              <span className="text-xs text-muted-foreground">
                {new Date(row.startedAt).toLocaleTimeString()}
              </span>
              <Badge variant="secondary">
                <StatusLabel value={row.status} />
              </Badge>
            </button>
          ))}
        </div>
      </Section>
    </div>
  );
}
