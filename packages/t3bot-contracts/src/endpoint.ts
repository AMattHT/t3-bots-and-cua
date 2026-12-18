import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { EndpointId, T3BotId, Name, Timestamp, NonNegative } from "./base.ts";
import { CuaMode, CuaBackend } from "./cua.ts";
export { EndpointId };
export const EndpointOs = Schema.Literals(["windows", "linux", "macos"]);
export type EndpointOs = typeof EndpointOs.Type;
export const EndpointArch = Schema.Literals(["x64", "arm64", "unknown"]);
export type EndpointArch = typeof EndpointArch.Type;
export const EndpointTransport = Schema.Literals([
  "local",
  "linked-environment",
  "ssh",
  "remote-agent",
]);
export type EndpointTransport = typeof EndpointTransport.Type;
export const EndpointShell = Schema.Literals([
  "auto",
  "powershell",
  "pwsh",
  "cmd",
  "bash",
  "zsh",
  "sh",
]);
export type EndpointShell = typeof EndpointShell.Type;
export const EndpointApprovalMode = Schema.Literals([
  "auto",
  "ask-risky",
  "ask-every",
  "read-only",
]);
export type EndpointApprovalMode = typeof EndpointApprovalMode.Type;
const path = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\0\r\n]+$/),
);
const bounded = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const timeout = bounded(1000, 600000);
export const AgentBaseUrl = path.check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        /^https?:\/\/[^/?#@\\\s]+(?:\/[a-zA-Z0-9_~.-]+)*\/?$/i.test(value) &&
        !value.split("/").some((segment) => segment === "." || segment === "..") &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }),
);
export const EndpointConnectionConfig = Schema.Union([
  Schema.Struct({
    transport: Schema.Literal("local"),
    defaultShell: Schema.optionalKey(EndpointShell),
  }),
  Schema.Struct({ transport: Schema.Literal("linked-environment"), environmentId: Name }),
  Schema.Struct({
    transport: Schema.Literal("ssh"),
    host: Name.check(Schema.isPattern(/^[a-z0-9_:][a-z0-9_.:-]*$/i)),
    port: Schema.optionalKey(bounded(1, 65535)),
    username: Schema.optionalKey(Name.check(Schema.isPattern(/^[\w.][\w.\\-]*$/))),
    identityFile: Schema.optionalKey(path),
    remoteOs: Schema.optionalKey(EndpointOs),
  }),
  Schema.Struct({
    transport: Schema.Literal("remote-agent"),
    baseUrl: AgentBaseUrl,
    authTokenEnvVar: Schema.optionalKey(Name.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/))),
    tlsVerify: Schema.optionalKey(Schema.Boolean),
    agentKind: Schema.optionalKey(Schema.Literals(["t3-endpoint", "screenrmm", "custom"])),
  }),
]);
export type EndpointConnectionConfig = typeof EndpointConnectionConfig.Type;
const patterns = Schema.Array(Name).check(Schema.isMaxLength(64));
export const EndpointPolicy = Schema.Struct({
  approvalMode: EndpointApprovalMode,
  maxConcurrency: bounded(1, 16).pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
  commandTimeoutMs: timeout.pipe(Schema.withDecodingDefaultKey(Effect.succeed(60000))),
  defaultCwd: Schema.optionalKey(path),
  allowedCommandPrefixes: patterns,
  blockedCommandPatterns: patterns,
});
export type EndpointPolicy = typeof EndpointPolicy.Type;
export const EndpointCapabilities = Schema.Struct({
  terminal: Schema.Boolean,
  shells: Schema.Array(EndpointShell),
  cua: Schema.Boolean,
  cuaAvailable: Schema.Boolean,
  cuaBackend: Schema.optionalKey(CuaBackend),
  cuaModes: Schema.Array(CuaMode),
  screenResolution: Schema.optionalKey(
    Schema.Struct({ width: bounded(1, 65536), height: bounded(1, 65536) }),
  ),
});
export type EndpointCapabilities = typeof EndpointCapabilities.Type;
export const EndpointHealth = Schema.Struct({
  status: Schema.Literals(["online", "offline", "degraded", "unknown"]),
  latencyMs: Schema.optionalKey(NonNegative),
  lastCheckedAt: Schema.optionalKey(Timestamp),
  error: Schema.optionalKey(Schema.String),
});
export type EndpointHealth = typeof EndpointHealth.Type;
export const EndpointCreateInput = Schema.Struct({
  name: Name,
  connection: EndpointConnectionConfig,
  policy: EndpointPolicy,
  os: EndpointOs,
  arch: Schema.optionalKey(EndpointArch),
});
export type EndpointCreateInput = typeof EndpointCreateInput.Type;
export const EndpointUpdateInput = Schema.Struct({
  id: EndpointId,
  name: Schema.optionalKey(Name),
  connection: Schema.optionalKey(EndpointConnectionConfig),
  policy: Schema.optionalKey(EndpointPolicy),
  os: Schema.optionalKey(EndpointOs),
  arch: Schema.optionalKey(EndpointArch),
});
export type EndpointUpdateInput = typeof EndpointUpdateInput.Type;
export const Endpoint = Schema.Struct({
  ...EndpointCreateInput.fields,
  id: EndpointId,
  arch: EndpointArch,
  capabilities: EndpointCapabilities,
  health: EndpointHealth,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Endpoint = typeof Endpoint.Type;
export const EndpointCommandRunId = Name.pipe(Schema.brand("EndpointCommandRunId"));
export type EndpointCommandRunId = typeof EndpointCommandRunId.Type;
export const EndpointCommandStatus = Schema.Literals([
  "pending-approval",
  "running",
  "completed",
  "failed",
  "cancelled",
  "denied",
  "timed-out",
]);
export type EndpointCommandStatus = typeof EndpointCommandStatus.Type;
export const CommandRiskLevel = Schema.Literals(["safe", "moderate", "high", "blocked"]);
export type CommandRiskLevel = typeof CommandRiskLevel.Type;
const commandFields = {
  endpointId: EndpointId,
  botId: Schema.optionalKey(T3BotId),
  command: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(65536)),
  cwd: Schema.optionalKey(path),
};
export const EndpointExecRequest = Schema.Struct({
  ...commandFields,
  shell: Schema.optionalKey(EndpointShell),
  timeoutMs: Schema.optionalKey(timeout),
  reason: Schema.optionalKey(Schema.String),
});
export type EndpointExecRequest = typeof EndpointExecRequest.Type;
export const EndpointExecChunk = Schema.Struct({
  runId: EndpointCommandRunId,
  endpointId: EndpointId,
  stream: Schema.Literals(["stdout", "stderr"]),
  data: Schema.String,
  seq: NonNegative,
  timestamp: Timestamp,
});
export type EndpointExecChunk = typeof EndpointExecChunk.Type;
export const EndpointCommandRun = Schema.Struct({
  ...commandFields,
  id: EndpointCommandRunId,
  shell: EndpointShell,
  status: EndpointCommandStatus,
  riskLevel: CommandRiskLevel,
  riskReasons: Schema.Array(Schema.String),
  approvalItemId: Schema.optionalKey(Name),
  exitCode: Schema.optionalKey(Schema.Int),
  outputTail: Schema.String,
  truncated: Schema.Boolean,
  startedAt: Timestamp,
  finishedAt: Schema.optionalKey(Timestamp),
  durationMs: Schema.optionalKey(NonNegative),
});
export type EndpointCommandRun = typeof EndpointCommandRun.Type;
