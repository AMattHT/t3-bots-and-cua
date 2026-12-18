import { RegistryContext } from "@effect/atom-react";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, T3BOT_GUARDED_SCOPES } from "@t3tools/contracts";
import { T3BOT_WS_METHODS as M } from "@t3tools/t3bot-contracts/rpc";
import { useMessages } from "gt-react";
import { useContext, useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { formatEnvironmentQueryError } from "../state/query";

function command<K extends keyof typeof T3BOT_GUARDED_SCOPES>(tag: K) {
  return createEnvironmentRpcCommand(connectionAtomRuntime, { label: tag, tag });
}

export const commands = {
  botRun: command(M.botRun),
  botCreate: command(M.botCreate),
  botUpdate: command(M.botUpdate),
  botDelete: command(M.botDelete),
  endpointCreate: command(M.endpointCreate),
  endpointUpdate: command(M.endpointUpdate),
  endpointDelete: command(M.endpointDelete),
  endpointProbe: command(M.endpointProbe),
  terminalExecute: command(M.terminalExecute),
  terminalCancel: command(M.terminalCancel),
  terminalApprove: command(M.terminalApprove),
  terminalDeny: command(M.terminalDeny),
  cuaBegin: command(M.cuaBegin),
  cuaObserve: command(M.cuaObserve),
  cuaAct: command(M.cuaAct),
  cuaRunPlan: command(M.cuaRunPlan),
  cuaPause: command(M.cuaPause),
  cuaResume: command(M.cuaResume),
  cuaStop: command(M.cuaStop),
  cuaAnswerConfirmation: command(M.cuaAnswerConfirmation),
  cuaFinish: command(M.cuaFinish),
  memoryCreate: command(M.memoryCreate),
  memoryUpdate: command(M.memoryUpdate),
  memoryDelete: command(M.memoryDelete),
  skillCreate: command(M.skillCreate),
  skillUpdate: command(M.skillUpdate),
  skillDelete: command(M.skillDelete),
  skillRun: command(M.skillRun),
  routineCreate: command(M.routineCreate),
  routineUpdate: command(M.routineUpdate),
  routineDelete: command(M.routineDelete),
  routineRun: command(M.routineRun),
  routineCancel: command(M.routineCancel),
  inboxMarkRead: command(M.inboxMarkRead),
  inboxMarkUnread: command(M.inboxMarkUnread),
  inboxApprove: command(M.inboxApprove),
  inboxDeny: command(M.inboxDeny),
  inboxResolve: command(M.inboxResolve),
  inboxDismiss: command(M.inboxDismiss),
};

export const queries = {
  botList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.botList,
    tag: M.botList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  endpointList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.endpointList,
    tag: M.endpointList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  memoryList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.memoryList,
    tag: M.memoryList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  skillList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.skillList,
    tag: M.skillList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  routineList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.routineList,
    tag: M.routineList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  routineListRuns: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.routineListRuns,
    tag: M.routineListRuns,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  terminalListRuns: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.terminalListRuns,
    tag: M.terminalListRuns,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  terminalGetRun: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.terminalGetRun,
    tag: M.terminalGetRun,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  cuaListSessions: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.cuaListSessions,
    tag: M.cuaListSessions,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  cuaListModelRecommendations: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.cuaListModelRecommendations,
    tag: M.cuaListModelRecommendations,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  cuaStatus: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.cuaStatus,
    tag: M.cuaStatus,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
  inboxList: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: M.inboxList,
    tag: M.inboxList,
    staleTimeMs: 0,
    idleTtlMs: 0,
  }),
};

export function useActions(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const resolve = useMessages();
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  async function run<I, A, E>(
    cmd: AtomCommand<{ environmentId: EnvironmentId; input: I }, A, E>,
    input: NoInfer<I>,
    success?: (value: A) => void,
    signal?: AbortSignal,
  ) {
    setError(null);
    setActive((n) => n + 1);
    const result = await runAtomCommand(
      registry,
      cmd,
      { environmentId, input },
      { reportFailure: false, signal },
    );
    setActive((n) => n - 1);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, resolve));
      return false;
    }
    success?.(result.value);
    return true;
  }
  return { run, error, busy: active > 0 };
}
