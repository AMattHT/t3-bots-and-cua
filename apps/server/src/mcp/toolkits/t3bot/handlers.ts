import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as B from "@t3tools/t3bot-contracts/index";
import * as Effect from "effect/Effect";
import * as T3BotService from "../../../t3bot/T3BotService.ts";
import { message, T3BotValidationError } from "../../../t3bot/errors.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  makeToolkit,
  type EndpointInput,
  type CuaInput,
  type AssistantInput,
  type MemoryInput,
} from "./tools.ts";

const required = <A>(value: A | null | undefined, name: string) =>
  value == null
    ? Effect.fail(new T3BotValidationError({ message: `This action needs ${name}.` }))
    : Effect.succeed(value);
const result = Effect.map((result: unknown) => ({ result }));
const refused = Effect.mapError(
  (cause: unknown) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: message(cause) }),
);
const denied = () =>
  new T3BotValidationError({
    message: "This bot or resource is unavailable to the calling thread.",
  });
const caller = Effect.fn("T3BotMcp.caller")(function* (id?: B.T3BotId) {
  const { thread } = yield* McpInvocationContext;
  if (!thread) return;
  const s = yield* T3BotService.T3BotService;
  const botId = s.botForThread(thread.threadId, id);
  if (!botId) return yield* denied();
  const bot = yield* s.getBot(botId);
  if (!bot.enabled || bot.threadId !== thread.threadId) return yield* denied();
  return bot;
});
const assigned = (bot: B.T3Bot, id: B.EndpointId) =>
  bot.assignedEndpointId === id || bot.endpointIds?.includes(id);
const target = Effect.fn("T3BotMcp.target")(function* (
  input: Pick<EndpointInput, "botId" | "endpointId">,
) {
  const s = yield* T3BotService.T3BotService;
  const bot = input.botId ? yield* s.getBot(input.botId) : undefined;
  const id = yield* required(input.endpointId ?? bot?.assignedEndpointId, "endpointId");
  if (bot && (!bot.enabled || !assigned(bot, id)))
    return yield* new T3BotValidationError({ message: "Endpoint is not assigned to this bot." });
  return id;
});
const endpoint = Effect.fn("T3BotMcp.endpoint")(
  function* (input: EndpointInput) {
    const bot = yield* caller(input.botId);
    const i = bot ? { ...input, botId: bot.id } : input;
    const s = yield* T3BotService.T3BotService;
    switch (i.action) {
      case "list":
        return (yield* s.listEndpoints()).filter((e) => !bot || assigned(bot, e.id));
      case "info":
        return yield* s.getEndpoint(yield* target(i));
      case "probe":
        return yield* s.probeEndpoint(yield* target(i));
      case "runs":
        return yield* s.listCommandRuns(i);
      case "cancel": {
        const id = yield* required(i.runId, "runId");
        if (bot && (yield* s.getCommandRun(id)).botId !== bot.id) return yield* denied();
        return yield* s.cancelCommandRun(id);
      }
      case "exec":
        return yield* s.executeCommand(
          B.EndpointExecRequest.make({
            ...i,
            endpointId: yield* target(i),
            command: yield* required(i.command, "command"),
          }),
        );
    }
  },
  result,
  refused,
);
const cua = Effect.fn("T3BotMcp.cua")(
  function* (input: CuaInput) {
    const bot = yield* caller(input.botId);
    const i = bot ? { ...input, botId: bot.id } : input;
    const s = yield* T3BotService.T3BotService;
    if (i.action === "models") return yield* s.listCuaModelRecommendations();
    if (bot && !bot.capabilities.cua) return yield* denied();
    if (i.action === "probe") return yield* s.probeCua(yield* target(i), i.demo);
    if (i.action === "begin" || i.action === "run_plan") {
      const cuaModelSelection = i.cuaModelSelection ?? bot?.cuaSafetyPolicy.cuaModelSelection;
      const start = {
        endpointId: yield* target(i),
        goal: yield* required(i.goal, "goal"),
        ...(i.botId ? { botId: i.botId } : {}),
        ...(i.mode ? { mode: i.mode } : {}),
        ...(i.demo ? { demo: true } : {}),
        ...(cuaModelSelection ? { cuaModelSelection } : {}),
      };
      if (i.action === "begin") return yield* s.beginCua(start);
      return yield* s.runCuaPlan({ ...start, steps: yield* required(i.steps, "steps") });
    }
    const id = yield* required(i.sessionId, "sessionId");
    if (bot) {
      const session = yield* s.getCuaSession(id);
      if (session.botId !== bot.id || !assigned(bot, session.endpointId)) return yield* denied();
    }
    switch (i.action) {
      case "status":
        return yield* s.getCuaSession(id);
      case "observe":
        return yield* s.observeCua(id, { includeAccessibility: i.includeAccessibility ?? false });
      case "act":
        return yield* s.actCua(id, yield* required(i.step, "step"), i.title);
      case "pause":
        return yield* s.pauseCua(id);
      case "resume":
        return yield* s.resumeCua(id);
      case "stop":
        return yield* s.stopCua(id);
      case "finish":
        return yield* s.finishCua(id, yield* required(i.summary, "summary"));
    }
  },
  result,
  refused,
);
const memory = Effect.fn("T3BotMcp.memory")(
  function* (input: MemoryInput) {
    const bot = yield* caller(input.botId);
    const i = bot ? { ...input, botId: bot.id } : input;
    const s = yield* T3BotService.T3BotService;
    if (bot && !bot.capabilities.memory) return yield* denied();
    switch (i.action) {
      case "list":
        return yield* s.listMemories(i.botId);
      case "search":
        return yield* s.searchMemories(yield* required(i.query, "query"), i.botId);
      case "save":
        return yield* s.createMemory({
          key: yield* required(i.key, "key"),
          content: yield* required(i.content, "content"),
          source: "mcp",
          enabled: true,
          ...(i.botId
            ? { scope: "bot" as const, botId: i.botId }
            : { scope: "shared" as const, botId: null }),
        });
      case "forget": {
        const id = yield* required(i.id, "id");
        if (bot && (yield* s.getMemory(id)).botId !== bot.id) return yield* denied();
        yield* s.deleteMemory(id);
        return true;
      }
    }
  },
  result,
  refused,
);
const assistant = Effect.fn("T3BotMcp.assistant")(
  function* (input: AssistantInput) {
    const bot = yield* caller(input.botId);
    const i = bot ? { ...input, botId: bot.id } : input;
    const s = yield* T3BotService.T3BotService;
    if (
      bot &&
      (i.action === "run_routine" || i.action === "upsert_routine" || i.action === "list_routines")
    ) {
      if (!bot.capabilities.routines || (i.id && (yield* s.getRoutine(i.id)).botId !== bot.id))
        return yield* denied();
    }
    if (
      bot &&
      !bot.capabilities.skills &&
      (i.action === "list_skills" || i.action === "save_skill_draft")
    )
      return yield* denied();
    switch (i.action) {
      case "list_bots":
        return bot ? [bot] : yield* s.listBots();
      case "get_bot":
        return yield* s.getBot(yield* required(i.botId, "botId"));
      case "list_skills":
        return yield* s.listSkills(i.botId);
      case "list_routines":
        return yield* s.listRoutines(i.botId);
      case "inbox":
        return (yield* s.listInbox({ limit: i.limit ?? 25 })).filter(
          (item) => !bot || item.botId === bot.id,
        );
      case "save_skill_draft":
        return yield* s.createSkill({
          name: yield* required(i.name, "name"),
          steps: yield* required(i.steps, "steps"),
          description: i.description ?? "",
          requiresApproval: true,
          status: "draft",
          ...(i.botId ? { botId: i.botId } : {}),
        });
      case "run_routine":
        return yield* s.runRoutineNow(yield* required(i.id, "id"));
      case "upsert_routine": {
        const { action: _, description: __, steps: ___, limit: ____, ...fields } = i;
        if (i.id) return yield* s.updateRoutine({ ...fields, id: i.id });
        return yield* s.createRoutine({
          botId: yield* required(i.botId, "botId"),
          name: yield* required(i.name, "name"),
          instruction: yield* required(i.instruction, "instruction"),
          scheduleKind: i.scheduleKind ?? "manual",
          scheduleExpr: i.scheduleExpr ?? "",
          enabled: i.enabled ?? false,
        });
      }
    }
  },
  result,
  refused,
);

export const makeLayer = (toolkit: ReturnType<typeof makeToolkit>) =>
  McpToolAccess.toLayer(toolkit, {
    t3bot_endpoint: McpToolAccess.either(
      (i) => ["list", "info", "runs"].includes(i.action),
      McpToolAccess.reads(endpoint),
      McpToolAccess.writesEnvironment(endpoint),
    ),
    t3bot_cua: McpToolAccess.either(
      (i) => ["models", "status"].includes(i.action),
      McpToolAccess.reads(cua),
      McpToolAccess.writesEnvironment(cua),
    ),
    t3bot_memory: McpToolAccess.either(
      (i) => ["list", "search"].includes(i.action),
      McpToolAccess.reads(memory),
      McpToolAccess.writesOwnerWork("change bot memory", memory),
    ),
    t3bot_assistant: McpToolAccess.either(
      (i) => ["list_bots", "get_bot", "list_skills", "list_routines", "inbox"].includes(i.action),
      McpToolAccess.reads(assistant),
      McpToolAccess.writesOwnerWork("manage bot skills and routines", assistant),
    ),
  });

export const registration = Effect.map(T3BotService.T3BotService, ({ isBotThread }) => {
  const toolkit = makeToolkit(isBotThread);
  return [toolkit, makeLayer(toolkit)] as const;
});
