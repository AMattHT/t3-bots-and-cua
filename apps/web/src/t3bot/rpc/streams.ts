import type { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import {
  subscribe,
  type EnvironmentRpcInput,
  type WsRpcProtocolClient,
} from "@t3tools/client-runtime/rpc";
import { createEnvironmentSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { T3BOT_WS_METHODS as M } from "@t3tools/t3bot-contracts/rpc";
import type { BotInboxItem, EndpointExecChunk } from "@t3tools/t3bot-contracts/index";
import * as Stream from "effect/Stream";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  appendOutput,
  initialScreen,
  isSessionOver,
  reduceScreen,
  type ScreenState,
} from "../logic";

type Tag = typeof M.inboxSubscribe | typeof M.cuaSubscribe | typeof M.terminalSubscribe;
export type StreamEvent<K extends Tag> = Stream.Success<ReturnType<WsRpcProtocolClient[K]>>;

// The shared subscription tag union predates these fork RPCs. Keep the extension local and
// derive both sides from the registered wire methods.
const follow = subscribe as unknown as <K extends Tag>(
  tag: K,
  input: EnvironmentRpcInput<K>,
) => Stream.Stream<StreamEvent<K>, unknown, EnvironmentSupervisor.EnvironmentSupervisor>;

export const terminalStream = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: M.terminalSubscribe,
  idleTtlMs: 0,
  subscribe: (input: EnvironmentRpcInput<typeof M.terminalSubscribe>) =>
    follow(M.terminalSubscribe, input).pipe(
      Stream.scan((): readonly EndpointExecChunk[] => [], appendOutput),
    ),
});
export const screenStream = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: M.cuaSubscribe,
  completeWhen: (state: ScreenState) => isSessionOver(state.phase),
  idleTtlMs: 0,
  subscribe: (input: EnvironmentRpcInput<typeof M.cuaSubscribe>) =>
    follow(M.cuaSubscribe, input).pipe(Stream.scan(initialScreen, reduceScreen)),
});
export const inboxStream = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: M.inboxSubscribe,
  idleTtlMs: 0,
  subscribe: () =>
    follow(M.inboxSubscribe, {}).pipe(
      Stream.scan(
        (): readonly BotInboxItem[] => [],
        (items, item) => [...items.filter((i) => i.id !== item.id), item].slice(-100),
      ),
    ),
});
