import {
  type BotInboxItem,
  type CuaModelRecommendation,
  CuaSessionId,
  type CuaStepEvent,
  EndpointCommandRunId,
  EndpointId,
} from "@t3tools/t3bot-contracts/index";
import { expect, it } from "vite-plus/test";
import {
  appendOutput,
  parseMessage,
  displayInstruction,
  groupModels,
  initialScreen,
  maxOutput,
  modelSelection,
  prioritizeInbox,
  reduceScreen,
  requiresDecision,
  screenPoint,
} from "./logic";

const timestamp = "2026-12-18T00:00:00Z";
const endpointId = EndpointId.make("local");
const sessionId = CuaSessionId.make("session");

it("ranks selectable models by subscription and keeps disconnected suggestions out of the override", () => {
  const live: CuaModelRecommendation = {
    model: "gemini-live",
    label: "Gemini Live",
    providerDisplayName: "Antigravity",
    providerInstanceId: "personal",
    driverKind: "antigravity",
    tier: "fast-vision",
    score: 100,
    estimatedSpeed: "ultra-fast",
    available: true,
    recommended: true,
    reasons: [],
  };
  const hydrogen = {
    ...live,
    model: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    recommended: false,
    score: 99,
  };
  const terra = {
    ...live,
    model: "gpt-6.1-terra",
    label: "OpenAI GPT-6.1 Terra",
    providerInstanceId: "codex",
    driverKind: "codex",
    available: false,
    recommended: false,
    score: 98,
  };
  const { connected, suggested } = groupModels({
    recommended: live,
    available: [hydrogen, terra, live],
    suggestedToConnect: [terra, { ...hydrogen, available: false }],
  });
  expect(connected.map((m) => m.label)).toEqual(["Gemini Live", "Gemini 4 Hydrogen"]);
  expect(suggested.map((m) => m.label)).toEqual(["OpenAI GPT-6.1 Terra"]);
  expect(modelSelection(terra)).toBeUndefined();
  expect(modelSelection(hydrogen)).toEqual({
    providerInstanceId: "personal",
    model: "gemini-4-hydrogen",
  });
  expect(modelSelection({ ...terra, available: true })).toEqual({
    providerInstanceId: "codex",
    model: "gpt-6.1-terra",
  });
});

it("pins live approvals, replacing resolved decisions even when a snapshot arrived late", () => {
  const item: BotInboxItem = {
    id: "a",
    kind: "terminal-approval",
    status: "pending",
    read: false,
    payload: {},
    title: "Run?",
    body: "test",
    createdAt: timestamp,
  };
  const info = { ...item, id: "b", kind: "info" as const, createdAt: "2026-12-19T00:00:00Z" };
  const confirmation = { ...item, id: "c", kind: "cua-confirmation" as const, read: true };
  const feed = prioritizeInbox([info, item], [confirmation, { ...item, status: "denied" }]);
  expect(feed.map((i) => i.id)).toEqual(["c", "b", "a"]);
  expect(feed.filter(requiresDecision)).toEqual([confirmation]);
  expect(requiresDecision(item)).toBe(true);
});

it("bounds both terminal characters and render spans while retaining the latest stderr", () => {
  const chunk = {
    endpointId,
    runId: EndpointCommandRunId.make("run"),
    stream: "stdout" as const,
    timestamp,
    data: "x".repeat(maxOutput + 5),
    seq: 1,
  };
  const last = { ...chunk, seq: 2, stream: "stderr" as const, data: "error" };
  const chunks = appendOutput(appendOutput([], chunk), last);
  expect(chunks.map((c) => c.data).join("")).toHaveLength(maxOutput);
  expect(chunks.at(-1)).toEqual(last);
  expect(
    appendOutput(
      Array.from({ length: 800 }, () => last),
      last,
    ),
  ).toHaveLength(512);
});

it("keeps only the latest screen, replaces pending steps and clears stale confirmations", () => {
  const request = {
    endpointId,
    sessionId,
    confirmId: "step",
    title: "Click",
    reason: "Approval required",
    createdAt: timestamp,
  };
  const step: CuaStepEvent = {
    sessionId,
    seq: 1,
    stepId: "step",
    timestamp,
    title: "Click",
    riskFlagged: true,
    outcome: "pending",
  };
  const pending = reduceScreen(initialScreen(), { type: "step", step }, 0);
  const waiting = reduceScreen(pending, { type: "confirm", request });
  expect(waiting.pending).toEqual(request);
  expect(waiting.phase).toBe("waiting-confirmation");
  const resumed = reduceScreen(waiting, { type: "phase", sessionId, phase: "running" });
  expect(resumed.pending).toBeUndefined();
  let state = reduceScreen(
    resumed,
    { type: "step", step: { ...step, outcome: "ran", screenshotBase64: "abc=" } },
    123,
  );
  expect(state.steps).toHaveLength(1);
  expect(state.steps[0]?.screenshotBase64).toBeUndefined();
  expect(state.durations.get("step")).toBe(123);
  for (let seq = 2; seq <= 60; seq++)
    state = reduceScreen(state, {
      type: "step",
      step: { ...step, seq, stepId: String(seq), outcome: "ran" },
    });
  expect(state.steps).toHaveLength(50);
  expect(state.screen?.screenshotBase64).toBe("abc=");
  expect(state.durations.size).toBeLessThanOrEqual(50);
});

it("maps a scaled screenshot to physical pixels without crossing screen edges", () => {
  const bounds = { left: 50, top: 20, width: 640, height: 360 };
  const size = { width: 1920, height: 1080 };
  expect(screenPoint(370, 200, bounds, size)).toEqual({ x: 960, y: 540 });
  expect(screenPoint(690, 380, bounds, size)).toEqual({ x: 1919, y: 1079 });
});

it("routes only explicit computer and terminal commands and preserves ordinary prompts", () => {
  expect(parseMessage("! echo hello")).toEqual({ kind: "terminal", text: "echo hello" });
  expect(parseMessage("/terminal whoami")).toEqual({ kind: "terminal", text: "whoami" });
  expect(parseMessage("/cua Find a window")).toEqual({ kind: "cua", text: "Find a window" });
  expect(parseMessage("/home/user/projects")).toEqual({
    kind: "message",
    text: "/home/user/projects",
  });
  const sent = "Assistant\nEndpoint Local\n\nKeep both\n\nparagraphs";
  expect(displayInstruction(sent, "server", "Assistant")).toBe("Keep both\n\nparagraphs");
  expect(displayInstruction(sent, "web", "Assistant")).toBe(sent);
});
