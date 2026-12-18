import { T3BotWsRpcGroup, T3BotRpcError, RpcScopeAuthorization } from "@t3tools/contracts";
import { T3BOT_WS_METHODS as M } from "@t3tools/t3bot-contracts/rpc";
import * as Effect from "effect/Effect";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as T3BotService from "./T3BotService.ts";
import { message } from "./errors.ts";

export const tags = Object.values(M);
export const group = T3BotWsRpcGroup.middleware(RpcScopeAuthorization).middleware(
  RpcInstrumentation.RpcInstrumentation,
);
const rpc = Effect.mapError((cause: unknown) => new T3BotRpcError({ message: message(cause) }));
export const layer = group.toLayer(
  Effect.gen(function* () {
    const s = yield* T3BotService.T3BotService;
    return group.of({
      [M.botList]: () => s.listBots().pipe(rpc),
      [M.botGet]: (i) => s.getBot(i.botId).pipe(rpc),
      [M.botCreate]: (i) => s.createBot(i).pipe(rpc),
      [M.botUpdate]: (i) => s.updateBot(i).pipe(rpc),
      [M.botDelete]: (i) => s.deleteBot(i.botId).pipe(rpc),
      [M.botRun]: (i) => s.runBot(i.botId, i.instruction).pipe(rpc),
      [M.botStop]: (i) => s.stopBot(i.botId, i.runId).pipe(rpc),
      [M.endpointList]: () => s.listEndpoints().pipe(rpc),
      [M.endpointGet]: (i) => s.getEndpoint(i.endpointId).pipe(rpc),
      [M.endpointCreate]: (i) => s.createEndpoint(i).pipe(rpc),
      [M.endpointUpdate]: (i) => s.updateEndpoint(i).pipe(rpc),
      [M.endpointDelete]: (i) => s.deleteEndpoint(i.endpointId).pipe(rpc),
      [M.endpointProbe]: (i) => s.probeEndpoint(i.endpointId).pipe(rpc),
      [M.terminalExecute]: (i) => s.executeCommand(i).pipe(rpc),
      [M.terminalCancel]: (i) => s.cancelCommandRun(i.runId).pipe(rpc),
      [M.terminalApprove]: (i) => s.approveCommandRun(i.runId).pipe(rpc),
      [M.terminalDeny]: (i) => s.denyCommandRun(i.runId).pipe(rpc),
      [M.terminalListRuns]: (i) => s.listCommandRuns(i).pipe(rpc),
      [M.terminalGetRun]: (i) => s.getCommandRun(i.runId).pipe(rpc),
      [M.terminalSubscribe]: (i) => s.subscribeTerminalChunks(i.endpointId),
      [M.cuaProbe]: (i) => s.probeCua(i.endpointId, i.demo).pipe(rpc),
      [M.cuaBegin]: (i) => s.beginCua(i).pipe(rpc),
      [M.cuaObserve]: (i) => s.observeCua(i.sessionId, i).pipe(rpc),
      [M.cuaAct]: (i) => s.actCua(i.sessionId, i.action, i.title).pipe(rpc),
      [M.cuaFinish]: (i) => s.finishCua(i.sessionId, i.summary).pipe(rpc),
      [M.cuaRunPlan]: (i) => s.runCuaPlan(i).pipe(rpc),
      [M.cuaListModelRecommendations]: () => s.listCuaModelRecommendations().pipe(rpc),
      [M.cuaSetMode]: (i) => s.setCuaMode(i.sessionId, i.mode).pipe(rpc),
      [M.cuaPause]: (i) => s.pauseCua(i.sessionId).pipe(rpc),
      [M.cuaResume]: (i) => s.resumeCua(i.sessionId).pipe(rpc),
      [M.cuaStop]: (i) => s.stopCua(i.sessionId).pipe(rpc),
      [M.cuaAnswerConfirmation]: (i) => s.answerCuaConfirmation(i.sessionId, i.decision).pipe(rpc),
      [M.cuaStatus]: (i) => s.getCuaSession(i.sessionId).pipe(rpc),
      [M.cuaListSessions]: (i) => s.listCuaSessions(i).pipe(rpc),
      [M.cuaSubscribe]: (i) => s.subscribeCuaEvents(i.sessionId),
      [M.memoryList]: (i) => s.listMemories(i.botId).pipe(rpc),
      [M.memoryGet]: (i) => s.getMemory(i.id).pipe(rpc),
      [M.memoryCreate]: (i) => s.createMemory(i).pipe(rpc),
      [M.memoryUpdate]: (i) => s.updateMemory(i).pipe(rpc),
      [M.memoryDelete]: (i) => s.deleteMemory(i.id).pipe(rpc),
      [M.memorySearch]: (i) => s.searchMemories(i.query, i.botId).pipe(rpc),
      [M.skillList]: (i) => s.listSkills(i.botId).pipe(rpc),
      [M.skillGet]: (i) => s.getSkill(i.id).pipe(rpc),
      [M.skillCreate]: (i) => s.createSkill(i).pipe(rpc),
      [M.skillUpdate]: (i) => s.updateSkill(i).pipe(rpc),
      [M.skillDelete]: (i) => s.deleteSkill(i.id).pipe(rpc),
      [M.skillRun]: (i) => s.runSkill(i.id, i.botId).pipe(rpc),
      [M.routineList]: (i) => s.listRoutines(i.botId).pipe(rpc),
      [M.routineGet]: (i) => s.getRoutine(i.id).pipe(rpc),
      [M.routineCreate]: (i) => s.createRoutine(i).pipe(rpc),
      [M.routineUpdate]: (i) => s.updateRoutine(i).pipe(rpc),
      [M.routineDelete]: (i) => s.deleteRoutine(i.id).pipe(rpc),
      [M.routineRun]: (i) => s.runRoutineNow(i.id).pipe(rpc),
      [M.routineCancel]: (i) => s.cancelRoutineRun(i.runId).pipe(rpc),
      [M.routineListRuns]: (i) => s.listRoutineRuns(i.routineId).pipe(rpc),
      [M.inboxList]: (i) => s.listInbox(i).pipe(rpc),
      [M.inboxGet]: (i) => s.getInboxItem(i.id).pipe(rpc),
      [M.inboxMarkRead]: (i) => s.markInboxRead(i.id, true).pipe(rpc),
      [M.inboxMarkUnread]: (i) => s.markInboxRead(i.id, false).pipe(rpc),
      [M.inboxApprove]: (i) => s.approveInboxItem(i.id).pipe(rpc),
      [M.inboxDeny]: (i) => s.denyInboxItem(i.id).pipe(rpc),
      [M.inboxResolve]: (i) => s.resolveInboxItem(i.id).pipe(rpc),
      [M.inboxDismiss]: (i) => s.dismissInboxItem(i.id).pipe(rpc),
      [M.inboxSubscribe]: () => s.subscribeInbox(),
    });
  }),
);
