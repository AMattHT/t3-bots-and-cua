import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  BotInboxItem,
  Endpoint,
  EndpointCommandRun,
  T3Bot,
} from "@t3tools/t3bot-contracts/index";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  MessageSquarePlusIcon,
  MonitorIcon,
  PlusIcon,
  TerminalIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import ChatView from "../components/ChatView";
import { Button } from "../components/ui/button";
import { Menu, MenuTrigger, MenuItem, MenuPopup } from "../components/ui/menu";
import { Textarea } from "../components/ui/textarea";
import { newThreadId } from "../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useEnvironmentProviders } from "../state/environments";
import { useProjects, useServerConfigs, useThreadVisibleTurnItems } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { Avatar } from "./Avatar";
import { Choice, Editor, ErrorText, StatusLabel } from "./Controls";
import { InboxRow } from "./Inbox";
import { Inspector } from "./Inspector";
import { parseMessage, displayInstruction } from "./logic";
import { ScreenDeck, useComputer } from "./ScreenDeck";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

type Props = {
  bot: T3Bot;
  endpoint: Endpoint | undefined;
  settings: () => void;
  inbox: () => void;
  approvals: readonly BotInboxItem[];
};
export function Conversation({ bot, endpoint, settings, inbox, approvals }: Props) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, canOperate, canEdit, refresh } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const config = useServerConfigs().get(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const defaultProject = projects.find((p) => p.title === "No project") ?? projects[0];
  const defaultSettings =
    defaultProject && config
      ? resolveProjectSettings(config.settings, defaultProject.id, defaultProject).settings
      : null;
  const defaultModelSelection =
    defaultSettings?.defaultModelSelection ??
    (config && defaultProject
      ? resolveProjectDefaultProviderModelSelection(providers, config.settings, defaultProject.id)
      : null);
  const [inspecting, inspect] = useState(false);
  const [binding, bind] = useState<"send" | "bind">();
  const [computer, open] = useState<{
    panel?: "control" | "terminal";
    goal?: string;
    autoStart?: boolean;
  }>();
  const [cuaEnvOverride, setCuaEnvOverride] = useState<EnvironmentId | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState<ReadonlyMap<string, string>>(new Map());
  const input = useRef<HTMLTextAreaElement>(null);
  const target = bot.threadId ? { environmentId, threadId: ThreadId.make(bot.threadId) } : null;
  const turns = useThreadVisibleTurnItems(target ? null : target);
  const desktop = useComputer(bot, endpoint, !!computer || inspecting, cuaEnvOverride);
  const execTarget = desktop.target;
  const terminalEnvId = execTarget?.environmentId ?? environmentId;
  const terminalEndpointId = execTarget?.endpointId ?? endpoint?.id;
  const terminalBotId = execTarget ? execTarget.botId : bot.id;
  const terminalActions = useActions(terminalEnvId);
  const history = useEnvironmentQuery(
    endpoint && terminalEndpointId && bot.capabilities.terminal && !target
      ? queries.terminalListRuns({
          environmentId: terminalEnvId,
          input: {
            endpointId: terminalEndpointId,
            ...(terminalBotId ? { botId: terminalBotId } : {}),
            limit: 10,
          },
        })
      : null,
  );
  const parsed = parseMessage(draft);
  const allowed =
    bot.enabled &&
    !busy &&
    (parsed.kind === "message"
      ? canEdit
      : !!endpoint && canOperate && bot.capabilities[parsed.kind]);
  async function autoBindAndMaybeSend(sendAfter: boolean) {
    if (!canEdit || !defaultProject || !defaultSettings || !defaultModelSelection) {
      bind(sendAfter ? "send" : "bind");
      return;
    }
    const next = newThreadId();
    const created = await run(threadEnvironment.create, {
      threadId: next,
      projectId: defaultProject.id,
      title: bot.name,
      modelSelection: defaultModelSelection,
      runtimeMode: defaultSettings.defaultRuntimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    if (!created) return;
    await run(commands.botUpdate, { id: bot.id, threadId: next }, () => {
      refresh();
      if (sendAfter) dispatch();
    });
  }
  function openThread() {
    if (target) void navigate({ to: "/$environmentId/$threadId", params: target });
    else void autoBindAndMaybeSend(false);
  }
  function insert(prefix: string) {
    setDraft(prefix + parsed.text);
    input.current?.focus();
  }
  function dispatch() {
    if (!allowed || !parsed.text) return;
    const botId = bot.id;
    const clear = () => setDraft((current) => (current === draft ? "" : current));
    if (parsed.kind === "message") {
      void run(commands.botRun, { botId, instruction: parsed.text }, (id) => {
        setSent((previous) => new Map([...previous, [id, parsed.text] as const].slice(-80)));
        clear();
      });
    } else if (endpoint && terminalEndpointId && parsed.kind === "terminal") {
      void terminalActions.run(
        commands.terminalExecute,
        {
          endpointId: terminalEndpointId,
          ...(terminalBotId ? { botId: terminalBotId } : {}),
          command: parsed.text,
          shell: "auto",
        },
        () => {
          clear();
          history.refresh();
        },
      );
    } else if (endpoint) {
      open({ panel: "control", goal: parsed.text });
      clear();
    }
  }
  const messages: { time: number; key: string; content: ReactNode }[] = [];
  for (const { item } of turns.slice(-200)) {
    if ((item.type !== "user_message" && item.type !== "assistant_message") || !item.text) continue;
    const user = item.type === "user_message";
    const text = user
      ? (sent.get(item.runId ?? "") ?? displayInstruction(item.text, item.creationSource, bot.name))
      : item.text;
    messages.push({
      key: item.id,
      time: DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
      content: (
        <div
          className={
            user
              ? "ml-auto w-fit max-w-[84%] rounded-3xl rounded-br-lg bg-primary px-4 py-2.5 text-primary-foreground"
              : "w-fit max-w-[94%] rounded-3xl rounded-bl-lg bg-muted/60 px-5 py-3.5"
          }
        >
          <p className="select-text leading-relaxed whitespace-pre-wrap wrap-anywhere">{text}</p>
        </div>
      ),
    });
  }
  for (const row of history.data ?? []) {
    if (row.status === "pending-approval" && approvals.some((a) => a.id === row.approvalItemId))
      continue;
    messages.push({
      key: row.id,
      time: Date.parse(row.startedAt),
      content: (
        <CommandResult
          row={row}
          latest={row === history.data?.[0]}
          terminal={() => open({ panel: "terminal" })}
        />
      ),
    });
  }
  for (const row of desktop.sessions.data ?? []) {
    messages.push({
      key: row.id,
      time: Date.parse(row.startedAt),
      content: (
        <div className="grid w-fit max-w-[94%] gap-2 rounded-2xl bg-muted/60 px-4 py-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <MonitorIcon className="size-4" />
            {endpoint?.name} ·{" "}
            <StatusLabel
              value={desktop.session?.id === row.id ? (desktop.phase ?? row.phase) : row.phase}
            />
          </div>
          <p className="wrap-anywhere">{row.goal}</p>
          {(row.summary || row.failure) && (
            <p className="text-muted-foreground wrap-anywhere">{row.summary ?? row.failure}</p>
          )}
          <div>
            <Button size="sm-pill" variant="secondary" onClick={() => open({})}>
              <T>View computer</T>
            </Button>
          </div>
        </div>
      ),
    });
  }
  const conversation = messages.sort((a, b) => a.time - b.time).slice(-80);
  return (
    <>
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="relative flex h-12 shrink-0 items-center justify-center border-b px-14">
          <button
            type="button"
            aria-expanded={inspecting}
            className="flex max-w-full items-center gap-2 rounded-full bg-muted/70 py-1.5 pr-3 pl-2 font-medium hover:bg-muted"
            onClick={() => inspect(!inspecting)}
          >
            <Avatar avatar={bot.avatar} size={24} />
            <span className="truncate">{bot.name}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          <div className="absolute right-3 flex items-center gap-1">
            {endpoint && (
              <>
                <Button
                  variant="ghost-muted"
                  size="icon-sm-pill"
                  aria-label={gt`View computer`}
                  onClick={() => open({ autoStart: true })}
                >
                  <MonitorIcon />
                </Button>
                {bot.capabilities.terminal && (
                  <Button
                    variant="ghost-muted"
                    size="icon-sm-pill"
                    aria-label={gt`Open terminal`}
                    onClick={() => open({ panel: "terminal" })}
                  >
                    <TerminalIcon />
                  </Button>
                )}
              </>
            )}
            <Button
              variant="ghost-muted"
              size="icon-sm-pill"
              disabled={!target && !canEdit}
              aria-label={target ? gt`Open full thread` : gt`Bind thread`}
              onClick={openThread}
            >
              {target ? <ArrowUpRightIcon /> : <MessageSquarePlusIcon />}
            </Button>
          </div>
        </header>
        {target ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {approvals.length > 0 && (
              <div className="mx-auto grid w-full max-w-3xl shrink-0 gap-2 px-4 pt-3">
                {approvals.map((item) => (
                  <InboxRow
                    key={item.id}
                    inline
                    item={item}
                    onDecision={() => {
                      history.refresh();
                      desktop.sessions.refresh();
                    }}
                  />
                ))}
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <ChatView
                key={target.threadId}
                environmentId={target.environmentId}
                threadId={target.threadId}
                routeKind="server"
                reserveTitleBarControlInset={false}
              />
            </div>
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto scrollbar-gutter-both">
              {conversation.length || approvals.length ? (
                <div className="mx-auto grid w-full max-w-3xl shrink-0 gap-4 px-5 py-6">
                  {conversation.map((m) => (
                    <div key={m.key} className="min-w-0">
                      {m.content}
                    </div>
                  ))}
                  {approvals.map((item) => (
                    <div key={item.id} className="max-w-lg">
                      <InboxRow
                        inline
                        item={item}
                        onDecision={() => {
                          history.refresh();
                          desktop.sessions.refresh();
                        }}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="m-auto flex max-w-full flex-col items-center gap-3 px-5 text-center">
                  <Avatar avatar={bot.avatar} size={84} />
                  <h2 className="max-w-full truncate text-2xl font-semibold tracking-tight">
                    {bot.name}
                  </h2>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      size="sm-pill"
                      variant="secondary"
                      disabled={!canEdit}
                      onClick={openThread}
                    >
                      <MessageSquarePlusIcon />
                      <T>Bind a thread</T>
                    </Button>
                    {endpoint && (
                      <Button size="sm-pill" variant="secondary" onClick={() => open({})}>
                        <MonitorIcon />
                        {execTarget?.label ?? endpoint.name}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="mx-auto grid w-full max-w-3xl gap-2 px-4 pt-2 pb-5">
              <ErrorText
                error={error ?? terminalActions.error ?? history.error ?? desktop.sessions.error}
              />
              {(busy || terminalActions.busy) && (
                <div
                  role="status"
                  className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
                >
                  {parsed.kind === "terminal" ? (
                    <>
                      <T>Running command…</T>
                      <Button
                        variant="secondary"
                        size="xs-pill"
                        onClick={() => open({ panel: "terminal" })}
                      >
                        <T>Open terminal</T>
                      </Button>
                    </>
                  ) : (
                    <T>Sending…</T>
                  )}
                </div>
              )}
              {!bot.enabled ? (
                <p className="text-center text-xs text-muted-foreground">
                  <T>This bot is disabled.</T>
                </p>
              ) : (
                parsed.kind !== "message" && (
                  <p className="truncate px-3 text-xs text-muted-foreground">
                    {parsed.kind === "terminal" ? gt`Terminal` : gt`Computer task`} ·{" "}
                    {execTarget?.label ?? endpoint?.name ?? gt`No computer assigned`}
                  </p>
                )
              )}
              <form
                className="flex min-w-0 items-end gap-1 rounded-3xl border bg-muted/50 p-2 focus-within:border-foreground/30"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (parsed.kind === "message" && !target) void autoBindAndMaybeSend(true);
                  else dispatch();
                }}
              >
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm-pill"
                        variant="ghost"
                        aria-label={gt`Message actions`}
                      />
                    }
                  >
                    <PlusIcon />
                  </MenuTrigger>
                  <MenuPopup side="top" align="start">
                    <MenuItem disabled={!target && !canEdit} onClick={openThread}>
                      {target ? <T>Open full thread</T> : <T>Bind thread</T>}
                    </MenuItem>
                    <MenuItem disabled={!endpoint} onClick={() => open({})}>
                      <MonitorIcon />
                      <T>View computer</T>
                    </MenuItem>
                    <MenuItem
                      disabled={!endpoint || !canOperate || !bot.capabilities.terminal}
                      onClick={() => insert("!")}
                    >
                      <TerminalIcon />
                      <T>Run a command</T>
                    </MenuItem>
                    <MenuItem
                      disabled={!endpoint || !canOperate || !bot.capabilities.cua}
                      onClick={() => insert("/cua ")}
                    >
                      <MonitorIcon />
                      <T>Start a computer task</T>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
                <div className="min-w-0 flex-1 [&_textarea]:resize-none">
                  <Textarea
                    ref={input}
                    unstyled
                    rows={1}
                    value={draft}
                    aria-label={gt`Message ${{ name: bot.name }}`}
                    placeholder={gt`Message ${{ name: bot.name }}`}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if (allowed && parsed.text) e.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                </div>
                <Button
                  size="icon-sm-pill"
                  type="submit"
                  disabled={!allowed || !parsed.text}
                  aria-label={gt`Send`}
                >
                  <ArrowUpIcon />
                </Button>
              </form>
            </div>
          </>
        )}
      </section>
      {inspecting && (
        <Inspector
          bot={bot}
          endpoint={endpoint}
          desktop={desktop}
          close={() => inspect(false)}
          settings={settings}
          open={() => open({ autoStart: true })}
          count={approvals.length}
          inbox={inbox}
        />
      )}
      {binding && (
        <BindThread
          bot={bot}
          send={binding === "send"}
          close={() => bind(undefined)}
          bound={() => {
            if (binding === "send") dispatch();
            bind(undefined);
          }}
        />
      )}
      {computer && endpoint && (
        <ScreenDeck
          bot={bot}
          endpoint={endpoint}
          initial={computer}
          desktop={desktop}
          overrideEnvironmentId={cuaEnvOverride}
          onSelectEnvironment={setCuaEnvOverride}
          close={() => {
            open(undefined);
            history.refresh();
            desktop.sessions.refresh();
          }}
        />
      )}
    </>
  );
}

function CommandResult({
  row,
  latest,
  terminal,
}: {
  row: EndpointCommandRun;
  latest: boolean;
  terminal: () => void;
}) {
  const { environmentId } = useCatalog();
  const [expanded, expand] = useState(latest);
  const detail = useEnvironmentQuery(
    expanded && row.truncated
      ? queries.terminalGetRun({ environmentId, input: { runId: row.id } })
      : null,
  );
  return (
    <div className="grid max-w-full gap-2 rounded-2xl bg-muted/60 px-4 py-3">
      <button
        className="flex min-w-0 items-center gap-2 text-left"
        type="button"
        onClick={() => expand(!expanded)}
        aria-expanded={expanded}
      >
        <TerminalIcon className="size-4 shrink-0" />
        <code className="flex-1 truncate text-xs">{row.command}</code>
        <span className="text-xs text-muted-foreground">
          <StatusLabel value={row.status} />
        </span>
        <ChevronDownIcon className="size-3.5" />
      </button>
      {expanded && (
        <>
          <ErrorText error={detail.error} />
          <pre className="max-h-48 select-text overflow-auto text-xs whitespace-pre-wrap wrap-anywhere">
            {detail.data?.outputTail ?? row.outputTail}
          </pre>
          <div>
            <Button size="sm-pill" variant="secondary" onClick={terminal}>
              <T>Open terminal</T>
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function BindThread({
  bot,
  send,
  close,
  bound,
}: {
  bot: T3Bot;
  send: boolean;
  close: () => void;
  bound: () => void;
}) {
  const gt = useGT();
  const { environmentId, refresh, canEdit } = useCatalog();
  const threads = useAtomValue(
    environmentThreadShells.environmentThreadsAtom(environmentId),
  ).filter((t) => !t.archivedAt && !t.deletedAt);
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const config = useServerConfigs().get(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const [threadId, select] = useState("");
  const [projectId, pick] = useState("");
  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  const settings =
    project && config
      ? resolveProjectSettings(config.settings, project.id, project).settings
      : null;
  const modelSelection =
    settings?.defaultModelSelection ??
    (config && project
      ? resolveProjectDefaultProviderModelSelection(providers, config.settings, project.id)
      : null);
  const create = !threadId;

  const { run, error, busy } = useActions(environmentId);
  async function save() {
    if (!canEdit) return;
    let id = threadId;
    if (create) {
      if (!project || !settings || !modelSelection) return;
      const next = newThreadId();
      if (
        !(await run(threadEnvironment.create, {
          threadId: next,
          projectId: project.id,
          title: bot.name,
          modelSelection,
          runtimeMode: settings.defaultRuntimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        }))
      )
        return;
      id = next;
      select(id);
    }
    await run(commands.botUpdate, { id: bot.id, threadId: id }, () => {
      refresh();
      bound();
    });
  }
  return (
    <Editor
      title={gt`Bind a thread`}
      onClose={close}
      onSave={() => void save()}
      saveLabel={send ? gt`Bind and send` : gt`Bind`}
      disabled={!canEdit || (create && (!modelSelection || !settings))}
      busy={busy}
      error={error}
    >
      <Choice<string>
        label={gt`T3 Code thread`}
        value={threadId}
        items={[["", gt`New thread`], ...threads.map((t) => [t.id, t.title] as const)]}
        onChange={select}
      />
      {create &&
        (project ? (
          <>
            <Choice<string>
              label={gt`Project`}
              value={project.id}
              items={projects.map((p) => [p.id, p.title] as const)}
              onChange={pick}
            />
            <p className="text-sm text-muted-foreground">
              {modelSelection
                ? gt`New thread in the project root using ${{ model: modelSelection.model }}.`
                : gt`Choose a default model in project settings or select an existing thread.`}
            </p>
          </>
        ) : (
          <p>
            <T>Add a project or choose an existing thread.</T>
          </p>
        ))}
      <p className="text-sm text-muted-foreground">
        <T>This thread receives bot instructions and access to its tools.</T>
      </p>
    </Editor>
  );
}
