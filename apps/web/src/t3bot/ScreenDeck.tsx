import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useQuietThreadShell } from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironments } from "../state/environments";
import type {
  CuaAction,
  CuaPlanStep,
  CuaSession,
  CuaStepEvent,
  Endpoint,
  T3Bot,
} from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import {
  MicIcon,
  MonitorIcon,
  SquareIcon,
  EyeIcon,
  TerminalIcon,
  XIcon,
  PauseIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "../components/ui/badge";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Terminal } from "./Terminal";
import { Button } from "../components/ui/button";
import { randomUUID } from "../lib/utils";
import { useEnvironmentSpeechInput } from "../speech/useEnvironmentSpeechInput";
import { useEnvironmentQuery } from "../state/query";
import { StatusLabel, Choice, ErrorText, Field, Section } from "./Controls";
import { resolveCuaExecutionTarget } from "./environments";
import { screenPoint, isSessionOver } from "./logic";
import { ModelPicker, SafetyFields, withModel } from "./ModelPicker";
import { QuickAction } from "./QuickAction";
import { screenStream } from "./rpc/streams";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function useComputer(
  bot: T3Bot,
  endpoint: Endpoint | undefined,
  watch: boolean,
  overrideEnvironmentId?: EnvironmentId,
) {
  const { environmentId: catalogEnvironmentId } = useCatalog();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const target = resolveCuaExecutionTarget({
    catalogEnvironmentId,
    bot,
    endpoint,
    environments,
    connectedIds,
    overrideEnvironmentId,
  });
  const targetEnvId = target?.environmentId ?? catalogEnvironmentId;
  const sessions = useEnvironmentQuery(
    target && bot.capabilities.cua
      ? queries.cuaListSessions({
          environmentId: targetEnvId,
          input: {
            endpointId: target.endpointId,
            ...(target.botId ? { botId: target.botId } : {}),
            limit: 10,
          },
        })
      : null,
  );
  const [last, setLast] = useState<CuaSession>();
  const [source, opened] = useState<{ id: string; demo: boolean }>();
  const [controller, setController] = useState<AbortController>();
  const latest = sessions.data?.[0];
  const selected = last && (!latest || last.updatedAt >= latest.updatedAt) ? last : latest;
  const status = useEnvironmentQuery(
    watch && selected
      ? queries.cuaStatus({ environmentId: targetEnvId, input: { sessionId: selected.id } })
      : null,
  );
  const session =
    selected && status.data && status.data.updatedAt >= selected.updatedAt ? status.data : selected;
  const stream = useEnvironmentQuery(
    watch && session && !session.finishedAt
      ? screenStream({ environmentId: targetEnvId, input: { sessionId: session.id } })
      : null,
  );
  const state = stream.data;
  const phase = session?.finishedAt ? session.phase : (state?.phase ?? session?.phase);
  const active = !!session && !session.finishedAt && !isSessionOver(phase);
  const screen = session?.privateModeApp
    ? undefined
    : (state?.screen ?? session?.steps.findLast((step) => !!step.screenshotBase64));
  function changed(next: CuaSession) {
    setLast(next);
    sessions.refresh();
    if (session?.id === next.id) status.refresh();
  }
  return {
    target,
    sessions,
    status,
    session,
    screen,
    state,
    phase,
    active,
    changed,
    controller,
    setController,
    opened,
    live: source && source.id === session?.id ? !source.demo : undefined,
    error: status.error ?? stream.error ?? sessions.error,
  };
}

type Props = {
  bot: T3Bot;
  endpoint: Endpoint;
  desktop: ReturnType<typeof useComputer>;
  initial: { panel?: "control" | "terminal"; goal?: string; autoStart?: boolean };
  overrideEnvironmentId?: EnvironmentId | undefined;
  onSelectEnvironment?: (environmentId: EnvironmentId | undefined) => void;
  close: () => void;
};
export function ScreenDeck({
  bot,
  endpoint,
  desktop,
  initial,
  overrideEnvironmentId,
  onSelectEnvironment,
  close,
}: Props) {
  const gt = useGT();
  const { environmentId: catalogEnvironmentId } = useCatalog();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const connectedEnvs = environments.filter((env) => connectedIds.includes(env.environmentId));
  const target = desktop.target;
  const environmentId = target?.environmentId ?? catalogEnvironmentId;
  const endpointId = target?.endpointId ?? endpoint.id;
  const targetBotId = target ? target.botId : bot.id;
  const targetName = target?.label ?? endpoint.name;
  const canOperate = useAtomValue(commands.terminalExecute.permissionAtom(environmentId));
  const { sessions, session, screen, state, phase, active, changed, controller, live, status } =
    desktop;
  const [panel, setPanel] = useState(initial.panel);
  const [point, setPoint] = useState<{ x: number; y: number; id: string }>();
  const stop = useActions(environmentId);
  const { run, busy, error } = useActions(environmentId);
  const pending =
    phase === "waiting-confirmation" ? (state?.pending ?? session?.pendingConfirmation) : undefined;
  const ready = phase === "running" && !busy && canOperate && bot.enabled && bot.capabilities.cua;
  const drive = session?.style === "drive";
  const byId = new Map(session?.steps.map((step) => [step.stepId, step]));
  for (const step of state?.steps ?? []) byId.set(step.stepId, step);
  const steps = [...byId.values()].sort((a, b) => b.seq - a.seq).slice(0, 50);
  const foreground = steps.find((step) => step.activeWindow || step.activeApp);
  const [backend, setBackend] = useState("live");
  const [policy, setPolicy] = useState(bot.cuaSafetyPolicy);
  const [goal, setGoal] = useState(initial.goal ?? "");
  const [plans, setSteps] = useState<readonly { key: string; step: CuaPlanStep }[]>([]);
  const autoStartedRef = useRef(false);
  const goalRef = useRef(goal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest goal readable by speech hook callback without re-registering recording session.
  useEffect(() => {
    goalRef.current = goal;
  });
  const speech = useEnvironmentSpeechInput({
    environmentId: catalogEnvironmentId,
    ownerKey: JSON.stringify(["t3bot-cua", bot.id, endpointId]),
    offerSetup: false,
    readDraft: () => ({
      text: goalRef.current,
      selection: { start: goalRef.current.length, end: goalRef.current.length },
    }),
    commitDraft: (next) => {
      setGoal(next);
    },
  });
  const recording = speech.state.phase === "recording" || speech.state.phase === "preparing";
  const transcribing =
    speech.state.phase === "transcribing" || speech.state.phase === "post-processing";
  function toggleVoice() {
    if (recording) void speech.stop();
    else void speech.start();
  }
  const owner = { endpointId, ...(targetBotId ? { botId: targetBotId } : {}) };
  function stepDone(step: CuaStepEvent) {
    if (step.outcome === "pending" || !state) status.refresh();
  }
  const selection = policy.cuaModelSelection;
  const thread = useQuietThreadShell(
    bot.threadId
      ? { environmentId: catalogEnvironmentId, threadId: ThreadId.make(bot.threadId) }
      : null,
  );
  const model = bot.modelSelection;
  const provider =
    model && typeof model === "object" && !Array.isArray(model)
      ? "providerInstanceId" in model
        ? model.providerInstanceId
        : "instanceId" in model
          ? model.instanceId
          : null
      : null;
  const inherited =
    typeof provider === "string" &&
    model &&
    typeof model === "object" &&
    "model" in model &&
    typeof model.model === "string"
      ? { providerInstanceId: provider, model: model.model }
      : thread
        ? {
            providerInstanceId: thread.modelSelection.instanceId,
            model: thread.modelSelection.model,
          }
        : undefined;
  const sessionModel = selection ?? inherited;
  const canStart =
    canOperate &&
    !!goal.trim() &&
    !busy &&
    bot.enabled &&
    bot.capabilities.cua &&
    !active &&
    sessions.isSuccess &&
    (!selection || !!(selection.model.trim() && selection.providerInstanceId.trim()));
  const input = {
    ...owner,
    goal,
    mode: policy.mode,
    safetyPolicy: policy,
    demo: backend === "demo",
    ...(sessionModel ? { cuaModelSelection: sessionModel } : {}),
  };
  function started(result: CuaSession) {
    changed(result);
    setBackend("live");
    setPolicy(bot.cuaSafetyPolicy);
    setPanel("control");
    setSteps([]);
    setGoal("");
    desktop.opened({ id: result.id, demo: input.demo });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-click live CUA starts and captures an initial desktop frame on open.
  useEffect(() => {
    if (
      !initial.autoStart ||
      autoStartedRef.current ||
      active ||
      busy ||
      !sessions.isSuccess ||
      !canOperate ||
      !bot.enabled ||
      !bot.capabilities.cua
    ) {
      return;
    }
    autoStartedRef.current = true;
    void run(
      commands.cuaBegin,
      {
        ...owner,
        goal: initial.goal?.trim() || gt`Live desktop view`,
        mode: policy.mode,
        safetyPolicy: policy,
        demo: false,
        ...(sessionModel ? { cuaModelSelection: sessionModel } : {}),
      },
      (result) => {
        changed(result);
        desktop.opened({ id: result.id, demo: false });
        if (result.style === "drive" && result.phase === "running") {
          void run(commands.cuaObserve, { sessionId: result.id, maxWidth: 1440 }, stepDone);
        }
      },
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- runs once per open when sessions finish loading
  }, [
    active,
    bot.capabilities.cua,
    bot.enabled,
    busy,
    canOperate,
    initial.autoStart,
    initial.goal,
    sessions.isSuccess,
  ]);
  async function plan() {
    const abort = new AbortController();
    desktop.setController(abort);
    await run(
      commands.cuaRunPlan,
      { ...input, steps: plans.map((entry) => entry.step) },
      started,
      abort.signal,
    );
    desktop.setController(undefined);
    sessions.refresh();
  }

  const acting = !!controller || !!state?.started;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        variant="media"
        mediaControlsPlacement="inside"
        bottomStickOnMobile={false}
        showCloseButton={false}
      >
        <div className="relative isolate flex h-[calc(90dvh-var(--media-dialog-titlebar-height,0px))] w-[92vw] max-w-full flex-col items-center justify-center gap-3 before:absolute before:-inset-x-[4vw] before:-inset-y-[5dvh] before:-z-10 before:bg-black/80">
          <div className="flex w-full items-center gap-3 text-sm">
            <div className="min-w-0 flex-1 truncate text-white">
              <DialogTitle>{targetName}</DialogTitle>
            </div>
            {onSelectEnvironment && connectedEnvs.length > 1 && !active && (
              <div className="max-w-56">
                <Choice<string>
                  compact
                  label={gt`Environment`}
                  value={overrideEnvironmentId ?? target?.directEnvironment?.environmentId ?? ""}
                  items={[
                    ...(!target?.directEnvironment ? [["", endpoint.name] as const] : []),
                    ...connectedEnvs.map((env) => [env.environmentId, env.label] as const),
                  ]}
                  onChange={(next) =>
                    onSelectEnvironment(next ? (next as EnvironmentId) : undefined)
                  }
                />
              </div>
            )}
            {foreground && (
              <span className="max-w-[40%] truncate text-white/80">
                {foreground.activeWindow ?? foreground.activeApp}
              </span>
            )}
            <Button
              variant="media-close"
              size="icon-sm-pill"
              aria-label={gt`Close computer`}
              onClick={close}
            >
              <XIcon />
            </Button>
          </div>
          <div className="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-2xl bg-black">
            {screen?.screenshotBase64 && active ? (
              <button
                type="button"
                aria-label={gt`Pick click coordinates`}
                className="flex max-h-full max-w-full cursor-crosshair items-center justify-center overflow-hidden rounded-xl"
                disabled={!drive || !ready}
                onClick={(e) => {
                  const bounds = e.currentTarget.querySelector("img")?.getBoundingClientRect();
                  if (!bounds) return;
                  const resolution =
                    screen.screenResolution ?? endpoint.capabilities.screenResolution;
                  if (resolution) {
                    setPoint({
                      ...screenPoint(e.clientX, e.clientY, bounds, resolution),
                      id: randomUUID(),
                    });
                    setPanel("control");
                  }
                }}
              >
                <img
                  className={
                    live === false
                      ? "aspect-video w-[min(90vw,110vh)] max-w-full"
                      : "block h-auto max-h-[68dvh] max-w-full"
                  }
                  draggable={false}
                  src={`data:${screen.screenshotMimeType ?? "image/png"};base64,${screen.screenshotBase64}`}
                  alt={gt`Latest desktop observation`}
                />
              </button>
            ) : (
              <div className="grid max-w-sm justify-items-center gap-3 px-4 text-center text-sm text-white/70">
                <MonitorIcon className="size-10" />
                {active && session ? (
                  session.privateModeApp ? (
                    <T>Private Mode hides screenshots.</T>
                  ) : (
                    <>
                      <p>{session.goal}</p>
                      {drive && (
                        <Button
                          variant="glass"
                          size="sm-pill"
                          disabled={!ready}
                          onClick={() =>
                            void run(
                              commands.cuaObserve,
                              { sessionId: session.id, maxWidth: 1440 },
                              stepDone,
                            )
                          }
                        >
                          <T>Observe screen</T>
                        </Button>
                      )}
                    </>
                  )
                ) : controller ? (
                  <T>Running plan…</T>
                ) : (
                  <>
                    <p>{targetName}</p>
                    {bot.capabilities.cua && bot.enabled && (
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button
                          variant="glass"
                          size="sm-pill"
                          disabled={!canOperate || busy || !sessions.isSuccess}
                          onClick={() =>
                            void run(
                              commands.cuaBegin,
                              { ...input, demo: false, goal: goal.trim() || gt`Control desktop` },
                              (result) => {
                                changed(result);
                                desktop.opened({ id: result.id, demo: false });
                                setPanel("control");
                              },
                            )
                          }
                        >
                          <T>Start live CUA</T>
                        </Button>
                        <Button
                          variant="glass"
                          size="sm-pill"
                          disabled={!canOperate || busy || !sessions.isSuccess}
                          onClick={() =>
                            void run(
                              commands.cuaBegin,
                              {
                                ...input,
                                demo: true,
                                goal: goal.trim() || gt`Explore the desktop`,
                              },
                              (result) => {
                                changed(result);
                                desktop.opened({ id: result.id, demo: true });
                                setPanel("control");
                              },
                            )
                          }
                        >
                          <T>Start demo</T>
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          <div className="relative flex w-full justify-center">
            <div className="absolute inset-x-0 bottom-full mb-3 flex flex-col items-center gap-2">
              {panel && !pending && (
                <div className="grid max-h-[56dvh] w-full max-w-2xl gap-3 overflow-y-auto rounded-3xl border bg-popover p-4 text-sm shadow-xl">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate font-semibold">
                      {panel === "terminal"
                        ? gt`Terminal`
                        : active
                          ? session?.goal
                          : gt`New desktop session`}
                    </h3>
                    {active && (
                      <Badge variant={live === false ? "secondary" : "warning"}>
                        {live === false ? <T>Demo</T> : live ? <T>Live</T> : <T>May be live</T>}
                      </Badge>
                    )}
                    <Button
                      variant="ghost-muted"
                      size="icon-sm-pill"
                      aria-label={gt`Hide controls`}
                      onClick={() => setPanel(undefined)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  {panel === "terminal" ? (
                    <Terminal bot={bot} endpoint={endpoint} target={target} />
                  ) : (
                    <>
                      {session && active ? (
                        <div className="grid gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">
                              <StatusLabel value={session.mode} />
                            </Badge>
                            {drive && (
                              <Button
                                size="sm-pill"
                                disabled={!ready}
                                onClick={() =>
                                  void run(
                                    commands.cuaObserve,
                                    { sessionId: session.id, maxWidth: 1440 },
                                    stepDone,
                                  )
                                }
                              >
                                <T>Observe</T>
                              </Button>
                            )}
                            <Button
                              size="sm-pill"
                              variant="secondary"
                              disabled={
                                !canOperate || busy || !(phase === "paused" || phase === "running")
                              }
                              onClick={() =>
                                void run(
                                  phase === "paused" ? commands.cuaResume : commands.cuaPause,
                                  { sessionId: session.id },
                                  changed,
                                )
                              }
                            >
                              {phase === "paused" ? <T>Resume</T> : <T>Pause</T>}
                            </Button>
                            {drive && (
                              <Button
                                size="sm-pill"
                                variant="ghost"
                                disabled={!ready}
                                onClick={() =>
                                  void run(
                                    commands.cuaFinish,
                                    { sessionId: session.id, summary: "" },
                                    changed,
                                  )
                                }
                              >
                                <T>Finish</T>
                              </Button>
                            )}
                          </div>
                          {drive && (
                            <QuickAction
                              key={point?.id ?? session.id}
                              point={point}
                              disabled={!ready}
                              send={(action) =>
                                void run(
                                  commands.cuaAct,
                                  { sessionId: session.id, action },
                                  stepDone,
                                )
                              }
                              launch={
                                live &&
                                bot.capabilities.terminal &&
                                session.mode === "act" &&
                                !session.privateModeApp
                                  ? { endpoint, bot }
                                  : undefined
                              }
                            />
                          )}
                        </div>
                      ) : (
                        !controller && (
                          <>
                            <div className="flex items-end gap-2">
                              <div className="min-w-0 flex-1">
                                <Field
                                  label={gt`Goal`}
                                  value={
                                    speech.preview
                                      ? `${speech.preview.committed}${speech.preview.tentative}`
                                      : goal
                                  }
                                  onChange={setGoal}
                                  placeholder={gt`What should happen on this desktop?`}
                                  maxLength={32768}
                                />
                              </div>
                              {speech.available && (
                                <Button
                                  type="button"
                                  size="icon-sm-pill"
                                  variant={recording ? "destructive" : "secondary"}
                                  aria-label={recording ? gt`Stop voice input` : gt`Dictate goal`}
                                  disabled={transcribing}
                                  onClick={toggleVoice}
                                >
                                  {recording ? (
                                    <SquareIcon className="size-3 fill-current" />
                                  ) : (
                                    <MicIcon />
                                  )}
                                </Button>
                              )}
                            </div>
                            <div className="flex flex-wrap items-end justify-between gap-2">
                              <Choice
                                label={gt`Backend`}
                                value={backend}
                                items={[
                                  ["demo", gt`Demo`],
                                  ["live", gt`Live`],
                                ]}
                                onChange={setBackend}
                              />
                              <Button
                                size="sm-pill"
                                disabled={!canStart}
                                onClick={() => void run(commands.cuaBegin, input, started)}
                              >
                                {backend === "demo" ? <T>Start demo</T> : <T>Start live session</T>}
                              </Button>
                            </div>
                            {backend === "live" && (
                              <p className="text-xs text-warning-foreground">{gt`Live actions can control ${{ name: targetName }}.`}</p>
                            )}
                            <details>
                              <summary className="cursor-pointer">
                                <T>Session safety and model</T>
                              </summary>
                              <div className="mt-3 grid gap-3">
                                <SafetyFields
                                  value={policy}
                                  minimum={bot.cuaSafetyPolicy}
                                  onChange={setPolicy}
                                />
                                <ModelPicker
                                  value={selection}
                                  allowMatch={!!inherited || !bot.cuaSafetyPolicy.cuaModelSelection}
                                  onChange={(m) => setPolicy(withModel(policy, m))}
                                />
                              </div>
                            </details>
                            <details className="min-w-0 rounded-xl border p-3">
                              <summary className="cursor-pointer text-sm font-medium">
                                <T>Multi-step plan</T>
                              </summary>
                              <div className="mt-3 grid min-w-0 gap-3">
                                <QuickAction
                                  disabled={plans.length >= 100}
                                  add={(step) => setSteps([...plans, { key: randomUUID(), step }])}
                                />
                                {plans.map(({ key, step }, index) => (
                                  <div className="flex min-w-0 items-center gap-2" key={key}>
                                    <span className="text-xs">{index + 1}</span>
                                    <code className="flex-1 truncate text-xs">
                                      {step.title} · {describe(step.action)}
                                    </code>
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      onClick={() => setSteps(plans.filter((_, i) => i !== index))}
                                    >
                                      <T>Remove</T>
                                    </Button>
                                  </div>
                                ))}
                                <Button
                                  disabled={!canStart || !plans.length}
                                  onClick={() => void plan()}
                                >
                                  <T>Run multi-step plan</T>
                                </Button>
                              </div>
                            </details>
                          </>
                        )
                      )}
                      {!!steps.length && (
                        <Section title={gt`Step timeline`}>
                          <ol className="max-h-64 divide-y overflow-auto">
                            {steps.map((step) => {
                              const duration = state?.durations.get(step.stepId);
                              return (
                                <li
                                  key={step.stepId}
                                  className="flex flex-wrap items-center gap-2 py-2 text-xs"
                                >
                                  <span className="text-muted-foreground">{step.seq}</span>
                                  <span>{step.title}</span>
                                  <code className="min-w-0 flex-1 truncate">
                                    {step.action && describe(step.action)}
                                  </code>
                                  <span>{step.note}</span>
                                  {duration !== undefined && (
                                    <span className="text-muted-foreground">{gt`${{ duration }} ms`}</span>
                                  )}
                                  <Badge variant={step.riskFlagged ? "warning" : "secondary"}>
                                    <StatusLabel value={step.outcome} />
                                  </Badge>
                                </li>
                              );
                            })}
                          </ol>
                        </Section>
                      )}
                    </>
                  )}
                </div>
              )}
              {pending && session && (
                <div
                  role="alert"
                  className="grid max-h-[50dvh] w-full max-w-lg gap-2 overflow-auto rounded-2xl border bg-popover p-4 text-sm shadow-xl"
                >
                  <strong>{pending.title}</strong>
                  <p>{pending.reason}</p>
                  {pending.action && (
                    <code className="text-xs wrap-anywhere">{describe(pending.action)}</code>
                  )}
                  <div className="flex justify-end gap-2">
                    {[false, true].map((allow) => (
                      <Button
                        key={String(allow)}
                        size="sm-pill"
                        variant={allow ? "default" : "secondary"}
                        disabled={!canOperate || busy}
                        onClick={() =>
                          void run(
                            commands.cuaAnswerConfirmation,
                            {
                              sessionId: session.id,
                              decision: { confirmId: pending.confirmId, allow },
                            },
                            changed,
                          )
                        }
                      >
                        {allow ? <T>Allow</T> : <T>Skip</T>}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {(desktop.error || error || stop.error || session?.failure) && (
                <div className="rounded-xl bg-popover">
                  <ErrorText error={desktop.error ?? error ?? stop.error ?? session?.failure} />
                </div>
              )}
            </div>
            <div className="flex max-w-full flex-wrap items-center justify-center gap-2 rounded-3xl border bg-popover/90 p-2 shadow-lg backdrop-blur-xl sm:gap-3 sm:pl-4">
              <span className="flex items-center gap-1.5 text-xs font-medium">
                {phase === "paused" ? (
                  <>
                    <PauseIcon className="size-4" />
                    <T>Paused</T>
                  </>
                ) : acting ? (
                  <>
                    <ZapIcon className="size-4" />
                    <T>Acting</T>
                  </>
                ) : (
                  <>
                    <EyeIcon className="size-4" />
                    {active && live === false ? (
                      <T>Demo</T>
                    ) : active ? (
                      <T>Watching</T>
                    ) : (
                      <T>Idle</T>
                    )}
                  </>
                )}
              </span>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                <T>Esc exit</T>
              </span>
              <Button
                size="sm-pill"
                variant={panel === "control" ? "secondary" : "default"}
                aria-expanded={panel === "control"}
                disabled={!bot.capabilities.cua || !bot.enabled}
                onClick={() => setPanel(panel === "control" ? undefined : "control")}
              >
                <T>Take control</T>
              </Button>
              <Button
                size="sm-pill"
                variant={panel === "terminal" ? "secondary" : "ghost"}
                aria-expanded={panel === "terminal"}
                disabled={!bot.capabilities.terminal || !bot.enabled}
                onClick={() => setPanel(panel === "terminal" ? undefined : "terminal")}
              >
                <TerminalIcon />
                <T>Terminal</T>
              </Button>
              {speech.available && (
                <Button
                  size="icon-sm-pill"
                  variant={recording ? "destructive" : "ghost"}
                  aria-label={recording ? gt`Stop voice input` : gt`Voice input`}
                  disabled={transcribing}
                  onClick={() => {
                    if (!recording && !active) setPanel("control");
                    toggleVoice();
                  }}
                >
                  {recording ? <SquareIcon className="size-3 fill-current" /> : <MicIcon />}
                </Button>
              )}
              <Button
                size="icon-sm-pill"
                variant="destructive"
                aria-label={gt`Emergency stop`}
                disabled={!canOperate || stop.busy || (!active && !controller)}
                onClick={() => {
                  if (controller) controller.abort();
                  else if (session)
                    void stop.run(commands.cuaStop, { sessionId: session.id }, changed);
                }}
              >
                <SquareIcon className="size-3 fill-current" />
              </Button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
function describe(action: CuaAction) {
  switch (action.type) {
    case "click":
      return [action.button, action.clicks === 2 ? "×2" : "", `(${action.x}, ${action.y})`]
        .filter(Boolean)
        .join(" ");
    case "move":
      return `(${action.x}, ${action.y})`;
    case "drag":
      return `(${action.fromX}, ${action.fromY}) → (${action.toX}, ${action.toY})`;
    case "scroll":
      return `(${action.x}, ${action.y}) · Δ ${action.deltaX}, ${action.deltaY}`;
    case "keypress":
      return action.keys.join(" + ");
    case "focus_app":
      return action.app;
    case "wait":
      return `${action.ms} ms`;
    case "type":
    case "observe":
    case "list_apps":
      return action.type;
  }
}
