import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as B from "@t3tools/t3bot-contracts/index";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as T3BotService from "../../../t3bot/T3BotService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const opt = Schema.optionalKey;
const name = B.BotSkill.fields.name;
const botId = opt(B.T3BotId);
const endpointId = opt(B.EndpointId);
const limit = opt(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })));
const endpoint = Schema.Struct({
  action: Schema.Literals(["list", "info", "probe", "exec", "runs", "cancel"]),
  endpointId,
  botId,
  limit,
  runId: opt(B.EndpointCommandRunId),
  command: opt(B.EndpointExecRequest.fields.command),
  cwd: B.EndpointExecRequest.fields.cwd,
  shell: opt(B.EndpointShell),
  timeoutMs: B.EndpointExecRequest.fields.timeoutMs,
  reason: opt(Schema.String),
});
const cua = Schema.Struct({
  action: Schema.Literals([
    "probe",
    "models",
    "begin",
    "observe",
    "act",
    "run_plan",
    "status",
    "pause",
    "resume",
    "stop",
    "finish",
  ]),
  endpointId,
  botId,
  sessionId: opt(B.CuaSessionId),
  goal: opt(B.CuaStart.fields.goal),
  mode: opt(B.CuaMode),
  demo: opt(Schema.Boolean),
  cuaModelSelection: opt(B.CuaModelSelection),
  step: opt(B.CuaAction),
  title: opt(name),
  steps: opt(B.CuaPlan.fields.steps),
  summary: opt(Schema.String),
  includeAccessibility: opt(Schema.Boolean),
});
const memory = Schema.Struct({
  action: Schema.Literals(["list", "search", "save", "forget"]),
  botId,
  id: opt(name),
  key: opt(name),
  content: opt(Schema.String),
  query: opt(Schema.String),
});
const assistant = Schema.Struct({
  action: Schema.Literals([
    "list_bots",
    "get_bot",
    "list_skills",
    "save_skill_draft",
    "list_routines",
    "upsert_routine",
    "run_routine",
    "inbox",
  ]),
  botId,
  id: opt(name),
  name: opt(name),
  description: opt(Schema.String),
  steps: opt(B.BotSkill.fields.steps),
  instruction: opt(Schema.String),
  scheduleKind: opt(B.BotRoutine.fields.scheduleKind),
  scheduleExpr: opt(Schema.String),
  enabled: opt(Schema.Boolean),
  limit,
});
export type EndpointInput = typeof endpoint.Type;
export type CuaInput = typeof cua.Type;
export type MemoryInput = typeof memory.Type;
export type AssistantInput = typeof assistant.Type;

export function makeToolkit(isBotThread: (threadId: string) => boolean) {
  const enabled = () => {
    const fiber = Fiber.getCurrent();
    const thread =
      fiber &&
      Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext)?.thread;
    return thread === undefined || isBotThread(thread.threadId);
  };
  const tool = <N extends string, P extends Schema.Struct.Fields>(
    name: N,
    description: string,
    fields: Schema.Struct<P>,
  ) =>
    Tool.make(name, {
      description,
      parameters: fields,
      success: Schema.Struct({ result: Schema.Unknown }),
      failure: OrchestratorMcpFailure,
      failureMode: "return" as const,
      dependencies: [
        McpInvocationContext.McpInvocationContext,
        ThreadManagementService.ThreadManagementService,
        T3BotService.T3BotService,
      ],
    })
      .annotate(Tool.Destructive, true)
      .annotate(McpSchema.EnabledWhen, enabled);
  return Toolkit.make(
    tool(
      "t3bot_endpoint",
      "Run shell commands or inspect assigned computers automatically (omit botId/endpointId to use the bot's computer). Pending approvals wait for the user.",
      endpoint,
    ),
    tool(
      "t3bot_cua",
      "Control the assigned computer's desktop GUI automatically (omit botId/endpointId to use the bot's computer & CUA model). Begin with goal, observe/act with sessionId, or run_plan.",
      cua,
    ),
    tool(
      "t3bot_memory",
      "Save key and content for botId or omit botId to share. No credentials. Forget by id.",
      memory,
    ),
    tool(
      "t3bot_assistant",
      "Inspect bots and inbox, save draft skills, or manage routines. Upsert creates without id and updates with id.",
      assistant,
    ),
  );
}
