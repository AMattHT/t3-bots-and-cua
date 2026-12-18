import { expect, it } from "@effect/vitest";
import {
  AuthTerminalOperateScope,
  EventId,
  ThreadId,
  AuthOrchestrationReadScope,
  ProviderDriverKind,
  ProviderInstanceId,
  T3BotWsRpcGroup,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import { PeerMcpClient } from "../peer/PeerMcpClient.ts";
import * as B from "@t3tools/t3bot-contracts/index";
import * as TestClock from "effect/testing/TestClock";
import { computeNextRoutineRunAt } from "./routineSchedule.ts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import * as T3Bot from "./layer.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as RpcTest from "effect/rpc/RpcTest";
import * as T3BotWsRpcLayer from "./T3BotWsRpcLayer.ts";
import * as T3BotDatabase from "./T3BotDatabase.ts";
import * as T3BotService from "./T3BotService.ts";

const endpointId = B.EndpointId.make("local");
const botId = B.T3BotId.make("assistant");
const provider = (driver: string, model: string, enabled = true) => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled,
  installed: true,
  status: "ready" as const,
  auth: { status: "authenticated" as const },
  version: null,
  checkedAt: "2026-12-18T00:00:00Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});
const providers = Layer.effect(
  ProviderRegistry.ProviderRegistry,
  Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
    ...registry,
    getProviders: Effect.succeed([
      provider("codex", "gpt-6.1-terra"),
      provider("antigravity", "gemini-4-hydrogen"),
      provider("disabled", "gemini-live", false),
    ]),
  })),
).pipe(Layer.provide(ProviderRegistry.layerEmpty));
const base = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "t3bot",
  providerRegistry: providers,
  adapterRegistry: ProviderAdapterRegistry.layerSingle(
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      model: "gpt-5",
      cwd: "/workspace",
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ),
});
const live = Layer.merge(T3Bot.layer, T3BotDatabase.layer).pipe(Layer.provideMerge(base));

it("covers every method and guards both ways of authorizing execution", () => {
  const m = B.T3BOT_WS_METHODS;
  expect(new Set(T3BotWsRpcGroup.requests.keys())).toEqual(new Set(Object.values(m)));
  for (const method of [
    m.terminalExecute,
    m.terminalApprove,
    m.inboxApprove,
    m.inboxDeny,
    m.cuaBegin,
    m.cuaAct,
    m.cuaRunPlan,
    m.cuaObserve,
    m.cuaAnswerConfirmation,
    m.cuaStop,
  ])
    expect(RPC_REQUIRED_SCOPES[method]).toBe(AuthTerminalOperateScope);
});

it.effect(
  "seeds an isolated WAL database, promotes primaries and removes endpoint assignments",
  () =>
    Effect.gen(function* () {
      const s = yield* T3BotService.T3BotService;
      const sql = yield* T3BotDatabase.T3BotDatabase;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.exists(path.join(config.stateDir, "t3bot.sqlite"))).toBe(true);
      expect(yield* fs.exists(config.dbPath)).toBe(false);
      expect(yield* sql`PRAGMA journal_mode`).toEqual([{ journal_mode: "wal" }]);
      expect(yield* sql`PRAGMA foreign_keys`).toEqual([{ foreign_keys: 1 }]);
      expect(yield* sql`PRAGMA busy_timeout`).toEqual([{ timeout: 5000 }]);
      const client = yield* RpcTest.makeClient(T3BotWsRpcLayer.group).pipe(
        Effect.provide(
          Layer.mergeAll(
            T3BotWsRpcLayer.layer,
            RpcAuthorization.layer([AuthOrchestrationReadScope]),
            RpcInstrumentation.makeRpcInstrumentationLayer({
              surface: undefined,
              userAgent: undefined,
            }),
          ),
        ),
      );
      const assistant = yield* client[B.T3BOT_WS_METHODS.botGet]({ botId });
      expect(
        yield* Effect.flip(client[B.T3BOT_WS_METHODS.inboxApprove]({ id: "unavailable" })),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthTerminalOperateScope,
      });
      expect(assistant).toMatchObject({
        name: "Assistant",
        primary: true,
        pinned: true,
        assignedEndpointId: endpointId,
        cuaSafetyPolicy: { mode: "act", askBeforeRiskySteps: true },
      });
      const local = yield* s.getEndpoint(endpointId);
      expect(local).toMatchObject({
        name: "Local Machine",
        policy: { maxConcurrency: 2, approvalMode: "ask-risky" },
      });
      const endpoint = yield* s.createEndpoint({ ...local, name: "Backup" });
      yield* s.updateEndpoint({ id: endpoint.id, name: "Test" });
      expect((yield* s.getEndpoint(endpoint.id)).name).toBe("Test");
      const other = yield* s.createBot({
        ...assistant,
        name: "Other",
        assignedEndpointId: endpoint.id,
        endpointIds: [endpoint.id, endpointId],
      });
      expect((yield* s.listBots()).map((b) => b.primary)).toEqual([true, false]);
      yield* s.deleteEndpoint(endpoint.id);
      expect(yield* s.getBot(other.id)).toMatchObject({
        assignedEndpointId: null,
        endpointIds: [endpointId],
      });
      yield* s.updateBot({ id: other.id, boundaries: "Ask before publishing." });
      yield* s.deleteBot(other.id);
      expect(yield* s.listBots()).toMatchObject([{ primary: true, id: botId }]);
    }).pipe(Effect.provide(live)),
);

it.effect(
  "keeps secrets out of memory and includes only enabled facts and ready skills in prompts",
  () =>
    Effect.gen(function* () {
      const s = yield* T3BotService.T3BotService;
      const shared = {
        scope: "shared",
        botId: null,
        source: "test",
        key: "language",
        content: "French",
        enabled: true,
      } as const;
      const memory = yield* s.createMemory(shared);
      const privateFact = yield* s.createMemory({
        ...shared,
        scope: "bot",
        botId,
        key: "user",
        content: "Alice",
      });
      for (const content of ["sk-secret1234567890", "Bearer example", "password=secret"]) {
        expect(yield* Effect.flip(s.createMemory({ ...shared, content }))).toMatchObject({
          _tag: "T3BotValidationError",
        });
        expect(yield* Effect.flip(s.updateMemory({ id: memory.id, content }))).toMatchObject({
          _tag: "T3BotValidationError",
        });
      }
      expect(yield* s.searchMemories("fREN", botId)).toEqual([memory]);
      const skill = yield* s.createSkill({
        botId,
        name: "Translate",
        description: "",
        steps: ["Read page"],
        status: "draft",
        requiresApproval: true,
      });
      expect(yield* s.buildBotPromptContext(botId)).not.toContain("Translate");
      yield* s.updateSkill({ id: skill.id, status: "ready" });
      yield* s.updateMemory({ id: privateFact.id, enabled: false });
      const prompt = yield* s.buildBotPromptContext(botId);
      expect(prompt).toContain("Translate");
      expect(prompt).toContain("French");
      expect(prompt).not.toContain("Alice");
      yield* s.deleteMemory(memory.id);
      yield* s.deleteSkill(skill.id);
      expect(yield* s.listSkills(botId)).toEqual([]);
      expect(yield* s.listMemories()).toHaveLength(1);
    }).pipe(Effect.provide(live)),
);

it.live("streams output, approves one exact request once and persists its original run id", () =>
  Effect.gen(function* () {
    const s = yield* T3BotService.T3BotService;
    const probe = yield* s.probeEndpoint(endpointId);
    expect(probe.health.status).toBe("online");
    const first = yield* s
      .subscribeTerminalChunks(endpointId)
      .pipe(Stream.runHead, Effect.forkScoped({ startImmediately: true }));
    const safe = yield* s.executeCommand({ endpointId, botId, command: "echo hello" });
    expect(safe.status).toBe("completed");
    expect(yield* Fiber.join(first)).toMatchObject({
      value: { runId: safe.id, data: expect.stringContaining("hello") },
    });
    const inbox = yield* s
      .subscribeInbox()
      .pipe(Stream.runHead, Effect.forkScoped({ startImmediately: true }));
    const pending = yield* s.executeCommand({
      endpointId,
      botId,
      command: "echo rm -rf example",
      timeoutMs: 10000,
    });
    expect(pending.status).toBe("pending-approval");
    const [item] = yield* s.listInbox({ unreadOnly: true });
    expect(item).toMatchObject({
      id: pending.approvalItemId,
      kind: "terminal-approval",
      payload: { runId: pending.id },
    });
    expect(yield* Fiber.join(inbox)).toMatchObject({ value: item });
    yield* s.markInboxRead(item!.id, true);
    expect(yield* s.listInbox({ unreadOnly: true })).toEqual([]);
    const answers = yield* Effect.all(
      [
        s.approveInboxItem(item!.id).pipe(Effect.result),
        s.approveCommandRun(pending.id).pipe(Effect.result),
      ],
      { concurrency: 2 },
    );
    expect(answers.filter((a) => a._tag === "Success")).toHaveLength(1);
    expect(yield* s.getInboxItem(item!.id)).toMatchObject({ status: "approved" });
    expect(yield* s.getCommandRun(pending.id)).toMatchObject({
      status: "completed",
      outputTail: expect.stringContaining("rm -rf example"),
    });
    expect(yield* s.listCommandRuns({ endpointId, botId })).toHaveLength(2);
    const denied = yield* s.executeCommand({ endpointId, command: "echo shutdown" });
    yield* s.denyInboxItem(denied.approvalItemId!);
    expect((yield* s.getCommandRun(denied.id)).status).toBe("denied");
  }).pipe(Effect.provide(live), Effect.scoped),
);

it.effect(
  "drives a demo, resolves its confirmation, releases the endpoint and ranks enabled models",
  () =>
    Effect.gen(function* () {
      const s = yield* T3BotService.T3BotService;
      const recommendations = yield* s.listCuaModelRecommendations();
      expect(recommendations.available.map((m) => m.model)).toEqual([
        "gemini-4-hydrogen",
        "gpt-6.1-terra",
      ]);
      expect(recommendations.recommended?.model).toBe("gemini-4-hydrogen");
      const start = {
        endpointId,
        botId,
        demo: true,
        goal: "Review email",
        cuaModelSelection: { providerInstanceId: "codex", model: "gpt-6.1-terra" },
      };
      const session = yield* s.beginCua(start);
      expect(session.cuaModelSelection).toEqual(start.cuaModelSelection);
      expect(yield* Effect.flip(s.beginCua(start))).toMatchObject({ _tag: "T3BotValidationError" });
      const frame = yield* s.subscribeCuaEvents(session.id).pipe(
        Stream.filter((e) => e.type === "step" && e.step.outcome === "ran"),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      const step = yield* s.observeCua(session.id);
      expect(step.screenshotBase64).toBeTruthy();
      const image = { screenshotBase64: step.screenshotBase64, screenshotMimeType: "image/png" };
      expect(yield* Fiber.join(frame)).toMatchObject({ value: { step: image } });
      expect((yield* s.getCuaSession(session.id)).steps.at(-1)).toMatchObject(image);
      yield* s.observeCua(session.id);
      expect(
        (yield* s.getCuaSession(session.id)).steps.filter((step) => step.screenshotBase64),
      ).toHaveLength(1);
      expect((yield* s.listCuaSessions({ botId }))[0]?.steps).toEqual([]);
      const sql = yield* T3BotDatabase.T3BotDatabase;
      expect(
        yield* sql`SELECT id FROM t3bot_cua_sessions WHERE instr(data,'screenshot')>0`,
      ).toEqual([]);
      const confirmation = yield* s.subscribeCuaEvents(session.id).pipe(
        Stream.filter((e) => e.type === "confirm"),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      const pending = yield* s.actCua(
        session.id,
        { type: "keypress", keys: ["Enter"] },
        "Send email",
      );
      expect(yield* Fiber.join(confirmation)).toMatchObject({
        value: { request: { confirmId: pending.stepId, botId } },
      });
      const [item] = yield* s.listInbox({ status: "pending" });
      expect(item).toMatchObject({ kind: "cua-confirmation", id: pending.stepId });
      expect((yield* s.approveInboxItem(item!.id)).status).toBe("approved");
      const finished = yield* s.finishCua(session.id, "Sent");
      expect(finished.steps.at(-1)?.outcome).toBe("ran");
      expect((yield* s.getCuaSession(session.id)).phase).toBe("completed");
      expect((yield* s.listCuaSessions({ botId }))[0]?.steps).toEqual([]);
      const plan = yield* s.runCuaPlan({
        ...start,
        steps: [{ title: "Delete", action: { type: "click", x: 1, y: 2 } }],
      });
      yield* s.denyInboxItem(plan.pendingConfirmation!.confirmId);
      expect((yield* s.getCuaSession(plan.id)).steps[0]?.outcome).toBe("not_run");
      const endpoint = yield* s.getEndpoint(endpointId);
      yield* s.updateEndpoint({
        id: endpointId,
        policy: { ...endpoint.policy, approvalMode: "read-only" },
      });
      const dry = yield* s.beginCua({ ...start, mode: "dry" });
      expect(yield* Effect.flip(s.setCuaMode(dry.id, "act"))).toMatchObject({
        _tag: "T3BotValidationError",
      });
      yield* s.stopCua(dry.id);
    }).pipe(Effect.provide(live)),
);

it.effect("reopens the database without duplicating seeds or reviving a desktop confirmation", () =>
  Effect.gen(function* () {
    const pending = yield* Effect.gen(function* () {
      const s = yield* T3BotService.T3BotService;
      const session = yield* s.beginCua({ endpointId, demo: true, goal: "Restart" });
      const step = yield* s.actCua(session.id, { type: "keypress", keys: ["Enter"] });
      const command = yield* s.executeCommand({ endpointId, command: "echo shutdown" });
      return { session, step, command };
    }).pipe(Effect.provide(T3Bot.layer));
    yield* Effect.gen(function* () {
      const s = yield* T3BotService.T3BotService;
      expect(yield* s.listBots()).toHaveLength(1);
      expect((yield* s.getCuaSession(pending.session.id)).phase).toBe("stopped");
      expect((yield* s.getInboxItem(pending.step.stepId)).status).toBe("dismissed");
      expect((yield* s.cancelCommandRun(pending.command.id)).status).toBe("cancelled");
      expect(yield* s.listInbox({ status: "pending" })).toEqual([]);
    }).pipe(Effect.provide(T3Bot.layer));
  }).pipe(Effect.provide(base)),
);

it.effect("serializes concurrent routine starts and allows another after cancellation", () =>
  Effect.gen(function* () {
    const s = yield* T3BotService.T3BotService;
    const routine = yield* s.createRoutine({
      botId,
      name: "Report",
      instruction: "Summarize",
      scheduleKind: "manual",
      scheduleExpr: "",
      enabled: true,
    });
    yield* s.updateRoutine({ id: routine.id, name: "Daily" });
    const outcomes = yield* Effect.forEach(
      [1, 2],
      () => s.runRoutineNow(routine.id).pipe(Effect.result),
      { concurrency: 2 },
    );
    expect(outcomes.filter((o) => o._tag === "Success")).toHaveLength(1);
    expect(yield* Effect.flip(s.deleteRoutine(routine.id))).toMatchObject({
      _tag: "T3BotValidationError",
    });
    expect(yield* Effect.flip(s.deleteBot(botId))).toMatchObject({ _tag: "T3BotValidationError" });
    const [first] = yield* s.listRoutineRuns(routine.id);
    expect((yield* s.cancelRoutineRun(first!.id)).status).toBe("cancelled");
    const next = yield* s.runRoutineNow(routine.id);
    expect(next.id).not.toBe(first!.id);
    yield* s.cancelRoutineRun(next.id);
    yield* s.deleteRoutine(routine.id);
    expect(yield* s.listRoutines()).toEqual([]);
  }).pipe(Effect.provide(live)),
);

it.effect(
  "reattaches to the dispatched thread run after restart without sending the routine twice",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:assistant");
      const occurredAt = DateTime.makeUnsafe(0);
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            id: EventId.make("thread:assistant:created"),
            type: "thread.created",
            threadId,
            occurredAt,
            payload: makeThread(threadId, occurredAt),
          },
        ],
      });
      const run = yield* Effect.gen(function* () {
        const s = yield* T3BotService.T3BotService;
        yield* s.updateBot({ id: botId, threadId });
        const routine = yield* s.createRoutine({
          name: "Check",
          instruction: "Check the queue",
          botId,
          scheduleKind: "manual",
          scheduleExpr: "",
          enabled: true,
        });
        return yield* s.runRoutineNow(routine.id);
      }).pipe(Effect.provide(T3Bot.layer));
      expect(run.status).toBe("running");
      yield* Effect.gen(function* () {
        const s = yield* T3BotService.T3BotService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        expect(s.isBotThread(threadId)).toBe(true);
        const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
        expect(runs).toHaveLength(1);
        expect((yield* s.cancelRoutineRun(run.id)).status).toBe("cancelled");
      }).pipe(Effect.provide(T3Bot.layer));
    }).pipe(Effect.provide(base)),
);

it.effect("boots with invalid agent trust and accepts a truncated successful peer command", () =>
  Effect.gen(function* () {
    const s = yield* T3BotService.T3BotService;
    const local = yield* s.getEndpoint(endpointId);
    const linked = yield* s.createEndpoint({
      ...local,
      connection: { transport: "linked-environment", environmentId: "peer" },
    });
    const run = yield* s.executeCommand({ endpointId: linked.id, command: "echo hello" });
    expect(run).toMatchObject({ status: "completed", exitCode: 0, outputTail: "retained tail" });
    const untrusted = yield* s.createEndpoint({
      ...local,
      connection: {
        transport: "remote-agent",
        baseUrl: "http://127.0.0.1:1",
        authTokenEnvVar: "TEST_TOKEN",
      },
    });
    expect((yield* s.probeEndpoint(untrusted.id)).health.status).toBe("offline");
  }).pipe(
    Effect.provide(
      T3Bot.layer.pipe(
        Layer.provide(
          Layer.succeed(
            PeerMcpClient,
            PeerMcpClient.of({
              call: ({ success }) =>
                Schema.decodeEffect(success)({
                  result: {
                    id: "peer-command",
                    endpointId: "local",
                    command: "echo hello",
                    shell: "sh",
                    status: "completed",
                    startedAt: "2026-12-18T00:00:00Z",
                    exitCode: 0,
                    truncated: true,
                    outputTail: "retained tail",
                    riskReasons: [],
                    riskLevel: "safe",
                  },
                }).pipe(Effect.orDie),
            }),
          ),
        ),
        Layer.provide(Layer.succeed(HostProcess.Environment, { T3BOT_TRUSTED_AGENTS: "{invalid" })),
        Layer.provide(base),
      ),
    ),
  ),
);

it.effect("computes routine schedules and fires due interval routines automatically", () =>
  Effect.gen(function* () {
    expect(
      computeNextRoutineRunAt(
        { enabled: true, scheduleKind: "cron", scheduleExpr: "30 8 * * *" },
        Date.parse("2026-12-18T08:00:00.000Z"),
      ),
    ).toBe("2026-12-18T08:30:00.000Z");
    expect(
      computeNextRoutineRunAt(
        { enabled: true, scheduleKind: "manual", scheduleExpr: "" },
        Date.parse("2026-12-18T08:00:00.000Z"),
      ),
    ).toBeUndefined();

    const s = yield* T3BotService.T3BotService;
    const routine = yield* s.createRoutine({
      name: "Scheduled health check",
      instruction: "Check disk space",
      botId,
      scheduleKind: "interval",
      scheduleExpr: "1m",
      enabled: true,
    });
    expect(routine.nextRunAt).toBeDefined();
    yield* TestClock.adjust("90 seconds");
    const runs = yield* s.listRoutineRuns(routine.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("queued");
  }).pipe(Effect.provide(T3Bot.layer.pipe(Layer.provide(base)))),
);
