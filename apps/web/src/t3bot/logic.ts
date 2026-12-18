import type {
  BotInboxItem,
  CuaModelRecommendation,
  CuaModelSelection,
  CuaSession,
  CuaStepEvent,
  EndpointExecChunk,
} from "@t3tools/t3bot-contracts/index";
import type { StreamEvent } from "./rpc/streams";

export function modelSelection(model: CuaModelRecommendation): CuaModelSelection | undefined {
  if (!model.available || !model.providerInstanceId) return;
  return { model: model.model, providerInstanceId: model.providerInstanceId };
}

export function groupModels(data: {
  recommended: CuaModelRecommendation | null;
  available: readonly CuaModelRecommendation[];
  suggestedToConnect: readonly CuaModelRecommendation[];
}) {
  const connected = data.available
    .filter(modelSelection)
    .toSorted((a, b) => Number(b.recommended) - Number(a.recommended) || b.score - a.score);
  const top = data.recommended;
  if (
    top &&
    modelSelection(top) &&
    !connected.some((m) => m.model === top.model && m.providerInstanceId === top.providerInstanceId)
  )
    connected.unshift(top);
  const suggested = data.suggestedToConnect.filter(
    (m) => !m.available && !connected.some((c) => c.model === m.model),
  );
  return { connected, suggested };
}

export function requiresDecision(item: Pick<BotInboxItem, "status" | "kind">) {
  return (
    item.status === "pending" &&
    (item.kind === "terminal-approval" || item.kind === "cua-confirmation")
  );
}

export function prioritizeInbox(
  snapshot: readonly BotInboxItem[],
  updates: readonly BotInboxItem[],
) {
  const byId = new Map(snapshot.map((item) => [item.id, item]));
  for (const item of updates) byId.set(item.id, item);
  return [...byId.values()]
    .toSorted(
      (a, b) =>
        Number(requiresDecision(b)) - Number(requiresDecision(a)) ||
        Number(b.status === "pending") - Number(a.status === "pending") ||
        b.createdAt.localeCompare(a.createdAt),
    )
    .slice(0, 100);
}

export const maxOutput = 64 * 1024;
export function appendOutput(chunks: readonly EndpointExecChunk[], chunk: EndpointExecChunk) {
  let remaining = maxOutput;
  const result: EndpointExecChunk[] = [];
  for (let i = chunks.length; i >= 0 && remaining > 0 && result.length < 512; i--) {
    const entry = i === chunks.length ? chunk : chunks[i]!;
    result.push(
      entry.data.length <= remaining ? entry : { ...entry, data: entry.data.slice(-remaining) },
    );
    remaining -= entry.data.length;
  }
  return result.reverse();
}

export type ScreenState = {
  phase?: CuaSession["phase"];
  pending?: CuaSession["pendingConfirmation"];
  steps: readonly CuaStepEvent[];
  durations: ReadonlyMap<string, number>;
  started?: { id: string; time: number } | undefined;
  screen?: CuaStepEvent;
};

export function isSessionOver(phase: CuaSession["phase"] | undefined) {
  return phase === "completed" || phase === "stopped" || phase === "failed";
}

export function initialScreen(): ScreenState {
  return { steps: [], durations: new Map() };
}

export function reduceScreen(
  state: ScreenState,
  event: StreamEvent<"t3bot.cua.subscribe">,
  now = performance.now(),
): ScreenState {
  if (event.type === "phase")
    return {
      ...state,
      phase: event.phase,
      pending: event.phase === "waiting-confirmation" ? state.pending : undefined,
    };
  if (event.type === "confirm")
    return { ...state, phase: "waiting-confirmation", pending: event.request };
  const step = event.step;
  const { screenshotBase64, ...record } = step;
  const steps = [...state.steps.filter((item) => item.stepId !== step.stepId), record].slice(-50);
  const durations = new Map(state.durations);
  if (step.outcome !== "pending" && state.started?.id === step.stepId)
    durations.set(step.stepId, Math.max(0, Math.round(now - state.started.time)));
  if (durations.size > 50) durations.delete(durations.keys().next().value!);
  return {
    ...state,
    steps,
    durations,
    started: step.outcome === "pending" ? { id: step.stepId, time: now } : undefined,
    ...(screenshotBase64 ? { screen: step } : {}),
  };
}

export function screenPoint(
  x: number,
  y: number,
  bounds: Pick<DOMRect, "left" | "top" | "width" | "height">,
  resolution: { width: number; height: number },
) {
  const scale = (position: number, size: number, pixels: number) =>
    Math.max(0, Math.min(pixels - 1, Math.floor((position * pixels) / size)));
  return {
    x: scale(x - bounds.left, bounds.width, resolution.width),
    y: scale(y - bounds.top, bounds.height, resolution.height),
  };
}

export function parseMessage(value: string) {
  const text = value.trim();
  if (/^\/cua(?:\s|$)/i.test(text)) return { kind: "cua" as const, text: text.slice(4).trim() };
  if (/^\/terminal(?:\s|$)/i.test(text))
    return { kind: "terminal" as const, text: text.slice(9).trim() };
  if (text.startsWith("!")) return { kind: "terminal" as const, text: text.slice(1).trim() };
  return { kind: "message" as const, text };
}
export function displayInstruction(text: string, source: string, name: string) {
  if (source !== "server" || !text.startsWith(name + "\n")) return text;
  const separator = text.indexOf("\n\n", name.length);
  return separator < 0 ? text : text.slice(separator + 2);
}
