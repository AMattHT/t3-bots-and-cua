import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as C from "./index.ts";

const now = "2026-12-18T12:30:00Z";
const record = { id: "r", createdAt: now, updatedAt: now };
const owner = { endpointId: "host", botId: "bot" };
const roundTrip = <A, I>(schema: Schema.Codec<A, I>, input: unknown) => {
  const decode = Schema.decodeUnknownSync(schema);
  const value = decode(input);
  expect(decode(Schema.encodeSync(schema)(value))).toEqual(value);
  return value;
};
const policy = {
  approvalMode: "ask-risky",
  allowedCommandPrefixes: [],
  blockedCommandPatterns: [],
};
it("normalizes IDs and applies policy defaults without accepting unsafe ranges or inline credentials", () => {
  const endpoint = roundTrip(C.Endpoint, {
    ...record,
    id: " host ",
    name: "RMM-Win11",
    os: "windows",
    arch: "x64",
    connection: {
      transport: "remote-agent",
      baseUrl: "https://rmm.example",
      authTokenEnvVar: "RMM_TOKEN",
    },
    policy,
    health: { status: "online" },
    capabilities: {
      shells: ["pwsh"],
      terminal: true,
      cua: false,
      cuaAvailable: false,
      cuaModes: [],
    },
  });
  expect(endpoint.id).toBe("host");
  expect(endpoint.policy).toMatchObject({ maxConcurrency: 2, commandTimeoutMs: 60000 });
  for (const patch of [
    { maxConcurrency: 0 },
    { maxConcurrency: 17 },
    { commandTimeoutMs: 999 },
    { commandTimeoutMs: 600001 },
  ])
    expect(() => roundTrip(C.EndpointPolicy, { ...policy, ...patch })).toThrow();
  for (const connection of [
    ...["/a/../b", "/a/%2e%2e/b", "/a?secret=x", "/a#token", "//agent", "/a%2fb"].map((path) => ({
      transport: "remote-agent",
      baseUrl: "https://host" + path,
    })),
    { transport: "ssh", host: "-oProxyCommand=x" },
    { transport: "ssh", host: "x", port: 65536 },
    { transport: "remote-agent", baseUrl: "https://user:pass@example.com" },
    { transport: "remote-agent", baseUrl: "https://example.com", authTokenEnvVar: "sk-raw-key" },
  ])
    expect(() => roundTrip(C.EndpointConnectionConfig, connection)).toThrow();
  roundTrip(C.EndpointCommandRun, {
    ...owner,
    id: "run",
    command: "dir",
    shell: "cmd",
    status: "completed",
    riskLevel: "safe",
    riskReasons: [],
    exitCode: 0,
    outputTail: "ok",
    truncated: false,
    startedAt: now,
  });
});
it("keeps confirmation and step metadata through session serialization and caps history", () => {
  const step = roundTrip(C.CuaStepEvent, {
    sessionId: "s",
    stepId: "x",
    seq: 1,
    title: "Submit",
    riskFlagged: true,
    outcome: "pending",
    timestamp: now,
  });
  const pendingConfirmation = roundTrip(C.CuaConfirmRequest, {
    ...owner,
    sessionId: "s",
    confirmId: "c",
    title: "Submit",
    reason: "Send",
    createdAt: now,
  });
  roundTrip(C.CuaConfirmDecision, { confirmId: "c", allow: false });
  const session = roundTrip(C.CuaSession, {
    ...owner,
    id: "s",
    style: "drive",
    mode: "act",
    phase: "waiting-confirmation",
    goal: "mail",
    steps: [step],
    pendingConfirmation,
    startedAt: now,
    updatedAt: now,
  });
  expect(() =>
    roundTrip(C.CuaSession, { ...session, steps: Array.from({ length: 101 }, () => step) }),
  ).toThrow();
});
it("round-trips bot records and rejects shared memory with a bot owner", () => {
  roundTrip(C.T3Bot, {
    ...record,
    name: "Operator",
    role: "endpoint-operator",
    autonomy: "supervised",
    avatar: { shape: "orb", color: "blue" },
    instructions: "inspect",
    assignedEndpointId: "host",
    primary: true,
    pinned: false,
    hidden: false,
    cuaSafetyPolicy: {
      mode: "act",
      askBeforeEveryAction: true,
      askBeforeRiskySteps: true,
      pauseOnUserInput: true,
      appNotes: {},
      cuaModelSelection: { providerInstanceId: "codex", model: "gpt-6.1-terra" },
    },
    modelSelection: { providerInstanceId: "claude", model: "chat" },
    enabled: true,
    capabilities: {
      terminal: true,
      cua: false,
      files: false,
      memory: true,
      skills: true,
      routines: false,
      delegateBots: false,
    },
  });
  const memory = roundTrip(C.BotMemoryItem, {
    ...record,
    botId: null,
    scope: "shared",
    key: "theme",
    content: "dark",
    source: "user",
    enabled: true,
  });
  expect(() => roundTrip(C.BotMemoryItem, { ...memory, botId: "bot" })).toThrow();
  roundTrip(C.BotSkill, {
    ...record,
    name: "inspect",
    description: "read",
    status: "ready",
    steps: ["dir"],
    requiresApproval: true,
  });
  roundTrip(C.BotRoutine, {
    ...record,
    botId: "bot",
    name: "inspect",
    instruction: "read",
    scheduleKind: "manual",
    scheduleExpr: "",
    enabled: true,
  });
  roundTrip(C.BotRoutineRun, {
    id: "run",
    routineId: "r",
    botId: "bot",
    status: "running",
    startedAt: now,
  });
  roundTrip(C.BotInboxItem, {
    id: "i",
    ...owner,
    kind: "terminal-approval",
    title: "Approve",
    body: "dir",
    status: "pending",
    read: false,
    payload: { runId: "run" },
    createdAt: now,
  });
});

it("round-trips bot assignment and provider options and bounds native action inputs", () => {
  roundTrip(C.T3BotUpdateInput, {
    id: "b",
    assignedEndpointId: null,
    endpointIds: ["other"],
    hidden: true,
    pinned: false,
    workspacePath: "/tmp/test",
    threadId: "t",
    boundaries: "Only Mail",
    modelSelection: { model: "chat" },
    cuaSafetyPolicy: {
      mode: "dry",
      askBeforeEveryAction: true,
      askBeforeRiskySteps: true,
      pauseOnUserInput: true,
      appNotes: {},
      cuaModelSelection: {
        model: "vision",
        providerInstanceId: "p",
        options: { fast: true, reasoning: "high" },
      },
    },
  });
  for (const invalid of [
    { type: "wait", ms: 30001 },
    { type: "click", x: 10, y: 20, clicks: 3 },
    { type: "keypress", keys: [] },
    { type: "move", x: "1;exit", y: 20 },
    { type: "observe", maxWidth: 100000 },
  ])
    expect(() => roundTrip(C.CuaAction, invalid)).toThrow();
});
