import type { BotRoutine, EndpointId, T3Bot } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
  DialogFooter,
} from "../components/ui/dialog";
import { Switch } from "../components/ui/switch";
import { PlusIcon, ClockIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import {
  StatusLabel,
  Choice,
  confirmDelete,
  Editor,
  Empty,
  ErrorText,
  Field,
  Section,
  ToggleField,
} from "./Controls";
import { EndpointChoice } from "./EndpointsPage";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function Routines({ bot }: { bot: T3Bot }) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const list = useEnvironmentQuery(
    queries.routineList({ environmentId, input: { botId: bot.id } }),
  );
  const { run, error, busy } = useActions(environmentId);
  const [selected, select] = useState<string>();
  const item = list.data?.find((r) => r.id === selected);
  return (
    <Section
      title={gt`Routines`}
      action={
        <Button
          variant="ghost-muted"
          size="icon-sm-pill"
          aria-label={gt`New routine`}
          disabled={!canEdit}
          onClick={() => select("new")}
        >
          <PlusIcon />
        </Button>
      }
    >
      <ErrorText error={list.error ?? error} />
      {!list.data?.length && (
        <Empty>
          <T>No routines yet.</T>
        </Empty>
      )}
      <div className="divide-y rounded-2xl bg-muted/60">
        {list.data?.map((r) => (
          <div key={r.id} className="flex min-w-0 items-center gap-2 px-3">
            <button
              type="button"
              onClick={() => select(r.id)}
              className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left"
            >
              <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{r.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  <Schedule item={r} />
                </span>
              </span>
            </button>
            <Switch
              size="sm"
              aria-label={gt`Active · ${{ name: r.name }}`}
              checked={r.enabled}
              disabled={!canEdit || busy}
              onCheckedChange={(enabled) =>
                void run(commands.routineUpdate, { id: r.id, enabled }, list.refresh)
              }
            />
          </div>
        ))}
      </div>
      {(item || selected === "new") && (
        <RoutineDetail
          key={selected}
          bot={bot}
          item={item}
          close={() => select(undefined)}
          refresh={list.refresh}
        />
      )}
    </Section>
  );
}

function Schedule({ item }: { item: BotRoutine }) {
  const gt = useGT();
  const expr = item.scheduleExpr;
  if (item.scheduleKind === "manual") return <T>On demand</T>;
  if (item.scheduleKind === "interval") return gt`Every ${{ expr }}`;
  if (item.scheduleKind === "once") return gt`Once · ${{ expr }}`;
  const [minute, hour, day, month, weekday] = expr.trim().split(/\s+/);
  if (
    day === "*" &&
    month === "*" &&
    /^\d{1,2}$/.test(hour ?? "") &&
    /^\d{1,2}$/.test(minute ?? "")
  ) {
    const time = [hour?.padStart(2, "0"), minute?.padStart(2, "0")].join(":");
    if (weekday === "*") return gt`Daily at ${{ time }}`;
    if (weekday === "1-5") return gt`Weekdays at ${{ time }}`;
  }
  return gt`Cron · ${{ expr }}`;
}

function History({ routineId }: { routineId: string }) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const {
    data,
    refresh,
    error: loadError,
  } = useEnvironmentQuery(queries.routineListRuns({ environmentId, input: { routineId } }));
  const active = data?.some((r) => r.status === "queued" || r.status === "running");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server exposes routine completion only through history.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  return (
    <div className="grid max-h-64 gap-2 overflow-y-auto border-t pt-2">
      <ErrorText error={error ?? loadError} />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <T>Run history</T>
        <Button variant="ghost" size="icon-xs" aria-label={gt`Refresh history`} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {!data?.length && (
        <Empty>
          <T>No runs yet.</T>
        </Empty>
      )}
      {data?.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="secondary">
            <StatusLabel value={r.status} />
          </Badge>
          {new Date(r.startedAt).toLocaleString()} {r.failure ?? r.summary}
          {(r.status === "running" || r.status === "queued") && (
            <Button
              variant="destructive-outline"
              size="xs"
              disabled={!canEdit || busy}
              onClick={() => void run(commands.routineCancel, { runId: r.id }, refresh)}
            >
              <T>Cancel run</T>
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

// The routine RPC dispatches instructions to the bot thread. Endpoint overrides are prompt
// instructions within its existing assignments, never permission changes.
const endpointPrefix = (id: EndpointId) => `Use endpoint ID ${id} for this routine.\n\n`;

function RoutineDetail({
  bot,
  item,
  close,
  refresh,
}: {
  bot: T3Bot;
  item: BotRoutine | undefined;
  close: () => void;
  refresh: () => void;
}) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const [editing, edit] = useState(!item);
  const [history, showHistory] = useState(false);
  const allowed = bot.endpointIds ?? [];
  const initial = allowed.find((id) => item?.instruction.startsWith(endpointPrefix(id)));
  const [override, setOverride] = useState<EndpointId | null>(initial ?? null);
  const [name, setName] = useState(item?.name ?? "");
  const [prompt, setPrompt] = useState(
    item?.instruction.slice(initial ? endpointPrefix(initial).length : 0) ?? "",
  );
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  const [scheduleKind, setKind] = useState(item?.scheduleKind ?? "manual");
  const [expr, setExpr] = useState(item?.scheduleExpr ?? "");
  function save() {
    const fields = {
      name: name.trim(),
      instruction: (override ? endpointPrefix(override) : "") + prompt,
      enabled,
      scheduleKind,
      scheduleExpr: scheduleKind === "manual" ? "" : expr.trim(),
    };
    const done = () => {
      refresh();
      close();
    };
    if (item) void run(commands.routineUpdate, { ...fields, id: item.id }, done);
    else void run(commands.routineCreate, { ...fields, botId: bot.id }, done);
  }
  if (item && !editing)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogPopup bottomStickOnMobile={false}>
          <DialogHeader>
            <DialogTitle>{item.name}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex items-center justify-between text-sm">
              <T>Active</T>
              <Switch
                aria-label={gt`Active`}
                checked={item.enabled}
                disabled={!canEdit || busy}
                onCheckedChange={(next) =>
                  void run(commands.routineUpdate, { id: item.id, enabled: next }, () => {
                    setEnabled(next);
                    refresh();
                  })
                }
              />
            </div>
            <div className="flex justify-between gap-3 text-sm">
              <T>Runs</T>
              <span className="text-right text-muted-foreground wrap-anywhere">
                <Schedule item={item} /> {item.timezone}
              </span>
            </div>
            <div className="grid gap-2">
              <h3 className="text-sm font-medium">
                <T>Instructions</T>
              </h3>
              <p className="max-h-64 select-text overflow-auto rounded-2xl bg-muted/60 p-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                {item.instruction}
              </p>
            </div>
            {!bot.threadId && (
              <Empty>
                <T>Bind a thread before running routines.</T>
              </Empty>
            )}
            {item.scheduleKind !== "manual" && (
              <Empty>
                <T>This server saves the schedule. Use Run now to start a run.</T>
              </Empty>
            )}
            <Button
              size="xs-pill"
              variant="ghost-muted"
              aria-expanded={history}
              onClick={() => showHistory(!history)}
            >
              <T>Run history</T>
            </Button>
            {history && <History key={item.lastRunAt} routineId={item.id} />}
            <ErrorText error={error} />
          </DialogPanel>
          <DialogFooter variant="bare">
            <div className="mr-auto">
              <Button
                size="sm-pill"
                variant="destructive-outline"
                disabled={!canEdit || busy}
                onClick={async () => {
                  if (await confirmDelete(gt`Delete ${{ name: item.name }} and its run history?`))
                    await run(commands.routineDelete, { id: item.id }, () => {
                      refresh();
                      close();
                    });
                }}
              >
                <T>Delete</T>
              </Button>
            </div>
            <Button
              size="sm-pill"
              variant="secondary"
              disabled={
                !bot.enabled || !bot.threadId || !bot.capabilities.routines || !canEdit || busy
              }
              onClick={() =>
                void run(commands.routineRun, { id: item.id }, () => {
                  refresh();
                  showHistory(true);
                })
              }
            >
              <T>Run now</T>
            </Button>
            <Button size="sm-pill" disabled={!canEdit || busy} onClick={() => edit(true)}>
              <T>Edit</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );
  return (
    <Editor
      title={item ? gt`Edit routine` : gt`New routine`}
      onClose={close}
      onSave={save}
      busy={busy}
      error={error}
      disabled={!canEdit || !name.trim() || !prompt.trim()}
    >
      <Field required maxLength={256} label={gt`Name`} value={name} onChange={setName} />
      <Field required multiline label={gt`Instructions`} value={prompt} onChange={setPrompt} />
      {!!allowed.length && (
        <>
          <EndpointChoice value={override} onChange={setOverride} allowed={allowed} />
          <p className="text-xs text-muted-foreground">
            <T>
              The override adds an instruction to use an additional endpoint assigned to this bot.
            </T>
          </p>
        </>
      )}
      <Choice
        label={gt`Schedule`}
        value={scheduleKind}
        onChange={setKind}
        items={[
          ["manual", gt`Manual`],
          ["interval", gt`Interval`],
          ["cron", gt`Cron`],
          ["once", gt`Once`],
        ]}
      />
      {scheduleKind !== "manual" && (
        <>
          <Field required label={gt`Schedule expression`} value={expr} onChange={setExpr} />
          <p className="text-xs text-muted-foreground">
            <T>This server saves the schedule. Use Run now to start a run.</T>
          </p>
        </>
      )}
      <ToggleField label={gt`Enabled`} checked={enabled} onChange={setEnabled} />
    </Editor>
  );
}
