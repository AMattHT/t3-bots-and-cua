import * as B from "@t3tools/t3bot-contracts/index";
import { T3BOT_WS_METHODS as M } from "@t3tools/t3bot-contracts/rpc";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Struct from "effect/Struct";
import { RunId } from "./baseSchemas.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";

export class T3BotRpcError extends Schema.TaggedError<T3BotRpcError>()("T3BotRpcError", {
  message: Schema.String,
}) {}
const error = Schema.Union([T3BotRpcError, EnvironmentAuthorizationError]);
const empty = Schema.Struct({});
const optional = Schema.optionalKey;
const id = B.BotSkill.fields.id;
const byId = Schema.Struct({ id });
const bot = Schema.Struct({ botId: B.T3BotId });
const endpoint = Schema.Struct({ endpointId: B.EndpointId });
const run = Schema.Struct({ runId: B.EndpointCommandRunId });
const session = Schema.Struct({ sessionId: B.CuaSessionId });
const limit = optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })));
const byBot = Schema.Struct({ botId: optional(B.T3BotId) });
const history = Schema.Struct({ ...byBot.fields, endpointId: optional(B.EndpointId), limit });
const probe = Schema.Struct({ ...endpoint.fields, demo: optional(Schema.Boolean) });
const begin = Schema.Struct({
  ...probe.fields,
  ...byBot.fields,
  goal: B.CuaStart.fields.goal,
  mode: optional(B.CuaMode),
  safetyPolicy: optional(B.CuaSafetyPolicy),
  cuaModelSelection: optional(B.CuaModelSelection),
});
const plan = Schema.Struct({ ...begin.fields, steps: B.CuaPlan.fields.steps });
const observation = Schema.Struct({
  ...session.fields,
  includeAccessibility: optional(Schema.Boolean),
  maxWidth: optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4096 }))),
});
const probeResult = Schema.Struct({
  available: Schema.Boolean,
  backend: B.CuaBackend,
  modes: Schema.Array(B.CuaMode),
  screenResolution: B.CuaObservation.fields.screenResolution,
});
const models = Schema.Struct({
  recommended: Schema.NullOr(B.CuaModelRecommendation),
  available: Schema.Array(B.CuaModelRecommendation),
  suggestedToConnect: Schema.Array(B.CuaModelRecommendation),
});
const event = Schema.Union([
  Schema.Struct({ type: Schema.Literal("phase"), phase: B.CuaPhase, ...session.fields }),
  Schema.Struct({ type: Schema.Literal("step"), step: B.CuaStepEvent }),
  Schema.Struct({ type: Schema.Literal("confirm"), request: B.CuaConfirmRequest }),
]);
const memoryFields = {
  key: id,
  content: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
};
const memoryCreate = Schema.Union([
  Schema.Struct({ ...memoryFields, scope: Schema.Literal("bot"), botId: B.T3BotId }),
  Schema.Struct({ ...memoryFields, scope: Schema.Literal("shared"), botId: Schema.Null }),
]);
const memoryUpdate = Schema.Struct({ id, ...Struct.map(memoryFields, optional) });
const skillCreate = B.BotSkill.mapFields(Struct.omit(["id", "createdAt", "updatedAt"]));
const skillUpdate = Schema.Struct({ ...Struct.map(skillCreate.fields, optional), id });
const routineCreate = B.BotRoutine.mapFields(
  Struct.omit(["id", "createdAt", "updatedAt", "lastRunAt", "lastStatus", "nextRunAt"]),
);
const routineUpdate = Schema.Struct({ ...Struct.map(routineCreate.fields, optional), id });
const inboxList = Schema.Struct({
  status: optional(B.BotInboxItem.fields.status),
  unreadOnly: optional(Schema.Boolean),
  limit,
});
export type T3BotInputs = {
  begin: typeof begin.Type;
  plan: typeof plan.Type;
  history: typeof history.Type;
  memoryCreate: typeof memoryCreate.Type;
  memoryUpdate: typeof memoryUpdate.Type;
  skillCreate: typeof skillCreate.Type;
  skillUpdate: typeof skillUpdate.Type;
  routineCreate: typeof routineCreate.Type;
  routineUpdate: typeof routineUpdate.Type;
  inboxList: typeof inboxList.Type;
};
export const T3BotWsRpcGroup = RpcGroup.make(
  Rpc.make(M.botList, { payload: empty, success: Schema.Array(B.T3Bot), error }),
  Rpc.make(M.botGet, { payload: bot, success: B.T3Bot, error }),
  Rpc.make(M.botCreate, { payload: B.T3BotCreateInput, success: B.T3Bot, error }),
  Rpc.make(M.botUpdate, { payload: B.T3BotUpdateInput, success: B.T3Bot, error }),
  Rpc.make(M.botDelete, { payload: bot, success: Schema.Void, error }),
  Rpc.make(M.botRun, {
    payload: Schema.Struct({ ...bot.fields, instruction: Schema.String }),
    success: RunId,
    error,
  }),
  Rpc.make(M.botStop, {
    payload: Schema.Struct({ ...bot.fields, runId: RunId }),
    success: Schema.Void,
    error,
  }),
  Rpc.make(M.endpointList, { payload: empty, success: Schema.Array(B.Endpoint), error }),
  Rpc.make(M.endpointGet, { payload: endpoint, success: B.Endpoint, error }),
  Rpc.make(M.endpointCreate, { payload: B.EndpointCreateInput, success: B.Endpoint, error }),
  Rpc.make(M.endpointUpdate, { payload: B.EndpointUpdateInput, success: B.Endpoint, error }),
  Rpc.make(M.endpointDelete, { payload: endpoint, success: Schema.Void, error }),
  Rpc.make(M.endpointProbe, { payload: endpoint, success: B.Endpoint, error }),
  Rpc.make(M.terminalExecute, {
    payload: B.EndpointExecRequest,
    success: B.EndpointCommandRun,
    error,
  }),
  Rpc.make(M.terminalCancel, { payload: run, success: B.EndpointCommandRun, error }),
  Rpc.make(M.terminalApprove, { payload: run, success: B.EndpointCommandRun, error }),
  Rpc.make(M.terminalDeny, { payload: run, success: B.EndpointCommandRun, error }),
  Rpc.make(M.terminalListRuns, {
    payload: history,
    success: Schema.Array(B.EndpointCommandRun),
    error,
  }),
  Rpc.make(M.terminalGetRun, { payload: run, success: B.EndpointCommandRun, error }),
  Rpc.make(M.terminalSubscribe, {
    payload: Schema.Struct({ endpointId: optional(B.EndpointId) }),
    success: B.EndpointExecChunk,
    error,
    stream: true,
  }),
  Rpc.make(M.cuaProbe, { payload: probe, success: probeResult, error }),
  Rpc.make(M.cuaBegin, { payload: begin, success: B.CuaSession, error }),
  Rpc.make(M.cuaObserve, { payload: observation, success: B.CuaStepEvent, error }),
  Rpc.make(M.cuaAct, {
    payload: Schema.Struct({ ...session.fields, action: B.CuaAction, title: optional(id) }),
    success: B.CuaStepEvent,
    error,
  }),
  Rpc.make(M.cuaFinish, {
    payload: Schema.Struct({ ...session.fields, summary: Schema.String }),
    success: B.CuaSession,
    error,
  }),
  Rpc.make(M.cuaRunPlan, { payload: plan, success: B.CuaSession, error }),
  Rpc.make(M.cuaListModelRecommendations, { payload: empty, success: models, error }),
  Rpc.make(M.cuaSetMode, {
    payload: Schema.Struct({ ...session.fields, mode: B.CuaMode }),
    success: B.CuaSession,
    error,
  }),
  Rpc.make(M.cuaPause, { payload: session, success: B.CuaSession, error }),
  Rpc.make(M.cuaResume, { payload: session, success: B.CuaSession, error }),
  Rpc.make(M.cuaStop, { payload: session, success: B.CuaSession, error }),
  Rpc.make(M.cuaAnswerConfirmation, {
    payload: Schema.Struct({ ...session.fields, decision: B.CuaConfirmDecision }),
    success: B.CuaSession,
    error,
  }),
  Rpc.make(M.cuaStatus, { payload: session, success: B.CuaSession, error }),
  Rpc.make(M.cuaListSessions, { payload: history, success: Schema.Array(B.CuaSession), error }),
  Rpc.make(M.cuaSubscribe, {
    payload: Schema.Struct({ sessionId: optional(B.CuaSessionId) }),
    success: event,
    error,
    stream: true,
  }),
  Rpc.make(M.memoryList, { payload: byBot, success: Schema.Array(B.BotMemoryItem), error }),
  Rpc.make(M.memoryGet, { payload: byId, success: B.BotMemoryItem, error }),
  Rpc.make(M.memoryCreate, { payload: memoryCreate, success: B.BotMemoryItem, error }),
  Rpc.make(M.memoryUpdate, { payload: memoryUpdate, success: B.BotMemoryItem, error }),
  Rpc.make(M.memoryDelete, { payload: byId, success: Schema.Void, error }),
  Rpc.make(M.memorySearch, {
    payload: Schema.Struct({ ...byBot.fields, query: Schema.String }),
    success: Schema.Array(B.BotMemoryItem),
    error,
  }),
  Rpc.make(M.skillList, { payload: byBot, success: Schema.Array(B.BotSkill), error }),
  Rpc.make(M.skillGet, { payload: byId, success: B.BotSkill, error }),
  Rpc.make(M.skillCreate, { payload: skillCreate, success: B.BotSkill, error }),
  Rpc.make(M.skillUpdate, { payload: skillUpdate, success: B.BotSkill, error }),
  Rpc.make(M.skillDelete, { payload: byId, success: Schema.Void, error }),
  Rpc.make(M.skillRun, {
    payload: Schema.Struct({ id, ...bot.fields }),
    success: RunId,
    error,
  }),
  Rpc.make(M.routineList, { payload: byBot, success: Schema.Array(B.BotRoutine), error }),
  Rpc.make(M.routineGet, { payload: byId, success: B.BotRoutine, error }),
  Rpc.make(M.routineCreate, { payload: routineCreate, success: B.BotRoutine, error }),
  Rpc.make(M.routineUpdate, { payload: routineUpdate, success: B.BotRoutine, error }),
  Rpc.make(M.routineDelete, { payload: byId, success: Schema.Void, error }),
  Rpc.make(M.routineRun, { payload: byId, success: B.BotRoutineRun, error }),
  Rpc.make(M.routineCancel, {
    payload: Schema.Struct({ runId: id }),
    success: B.BotRoutineRun,
    error,
  }),
  Rpc.make(M.routineListRuns, {
    payload: Schema.Struct({ routineId: id }),
    success: Schema.Array(B.BotRoutineRun),
    error,
  }),
  Rpc.make(M.inboxList, { payload: inboxList, success: Schema.Array(B.BotInboxItem), error }),
  Rpc.make(M.inboxGet, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxMarkRead, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxMarkUnread, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxApprove, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxDeny, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxResolve, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxDismiss, { payload: byId, success: B.BotInboxItem, error }),
  Rpc.make(M.inboxSubscribe, { payload: empty, success: B.BotInboxItem, error, stream: true }),
);
