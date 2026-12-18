import * as Schema from "effect/Schema";
import { Name, EndpointId, T3BotId, Timestamp } from "./base.ts";
import { CuaSafetyPolicy } from "./cua.ts";
export { T3BotId };
export const BotAutonomy = Schema.Literals(["supervised", "ask-risky", "autonomous"]);
export type BotAutonomy = typeof BotAutonomy.Type;
export const BotRolePreset = Schema.Literals([
  "endpoint-operator",
  "desktop-automator",
  "researcher",
  "triage",
  "custom",
]);
export type BotRolePreset = typeof BotRolePreset.Type;
export const BotAvatar = Schema.Struct({
  shape: Schema.Literals(["orb", "hex", "diamond", "shield", "terminal"]),
  color: Name,
});
export type BotAvatar = typeof BotAvatar.Type;
export const BotCapabilities = Schema.Struct({
  terminal: Schema.Boolean,
  cua: Schema.Boolean,
  files: Schema.Boolean,
  memory: Schema.Boolean,
  skills: Schema.Boolean,
  routines: Schema.Boolean,
  delegateBots: Schema.Boolean,
});
export type BotCapabilities = typeof BotCapabilities.Type;
const timestamps = { createdAt: Timestamp, updatedAt: Timestamp };
const botPreferences = {
  endpointIds: Schema.optionalKey(Schema.Array(EndpointId)),
  boundaries: Schema.optionalKey(Schema.String),
  workspacePath: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Name),
  modelSelection: Schema.optionalKey(Schema.Json),
};
export const T3BotCreateInput = Schema.Struct({
  name: Name,
  role: BotRolePreset,
  avatar: BotAvatar,
  autonomy: BotAutonomy,
  capabilities: BotCapabilities,
  instructions: Schema.String,
  ...botPreferences,
  assignedEndpointId: Schema.NullOr(EndpointId),
  cuaSafetyPolicy: CuaSafetyPolicy,
  primary: Schema.Boolean,
  pinned: Schema.Boolean,
  hidden: Schema.Boolean,
  enabled: Schema.Boolean,
});
export type T3BotCreateInput = typeof T3BotCreateInput.Type;
export const T3BotUpdateInput = Schema.Struct({
  id: T3BotId,
  name: Schema.optionalKey(Name),
  role: Schema.optionalKey(BotRolePreset),
  avatar: Schema.optionalKey(BotAvatar),
  autonomy: Schema.optionalKey(BotAutonomy),
  capabilities: Schema.optionalKey(BotCapabilities),
  instructions: Schema.optionalKey(Schema.String),
  ...botPreferences,
  assignedEndpointId: Schema.optionalKey(Schema.NullOr(EndpointId)),
  cuaSafetyPolicy: Schema.optionalKey(CuaSafetyPolicy),
  primary: Schema.optionalKey(Schema.Boolean),
  pinned: Schema.optionalKey(Schema.Boolean),
  hidden: Schema.optionalKey(Schema.Boolean),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type T3BotUpdateInput = typeof T3BotUpdateInput.Type;
export const T3Bot = Schema.Struct({ ...T3BotCreateInput.fields, id: T3BotId, ...timestamps });
export type T3Bot = typeof T3Bot.Type;
const fact = {
  id: Name,
  key: Name,
  content: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
  ...timestamps,
};
export const BotMemoryItem = Schema.Union([
  Schema.Struct({ ...fact, scope: Schema.Literal("bot"), botId: T3BotId }),
  Schema.Struct({ ...fact, scope: Schema.Literal("shared"), botId: Schema.Null }),
]);
export type BotMemoryItem = typeof BotMemoryItem.Type;
export const BotSkill = Schema.Struct({
  id: Name,
  botId: Schema.optionalKey(T3BotId),
  name: Name,
  description: Schema.String,
  status: Schema.Literals(["draft", "ready", "disabled"]),
  steps: Schema.Array(Schema.String),
  verification: Schema.optionalKey(Schema.String),
  requiresApproval: Schema.Boolean,
  ...timestamps,
});
export type BotSkill = typeof BotSkill.Type;
const runStatus = Schema.Literals(["queued", "running", "completed", "failed", "cancelled"]);
export const BotRoutine = Schema.Struct({
  id: Name,
  botId: T3BotId,
  name: Name,
  instruction: Schema.String,
  scheduleKind: Schema.Literals(["cron", "interval", "once", "manual"]),
  scheduleExpr: Schema.String,
  timezone: Schema.optionalKey(Name),
  enabled: Schema.Boolean,
  lastRunAt: Schema.optionalKey(Timestamp),
  lastStatus: Schema.optionalKey(runStatus),
  nextRunAt: Schema.optionalKey(Timestamp),
  ...timestamps,
});
export type BotRoutine = typeof BotRoutine.Type;
export const BotRoutineRun = Schema.Struct({
  id: Name,
  botId: T3BotId,
  routineId: Name,
  status: runStatus,
  startedAt: Timestamp,
  finishedAt: Schema.optionalKey(Timestamp),
  summary: Schema.optionalKey(Schema.String),
  failure: Schema.optionalKey(Schema.String),
});
export type BotRoutineRun = typeof BotRoutineRun.Type;
export const BotInboxItem = Schema.Struct({
  id: Name,
  kind: Schema.Literals(["terminal-approval", "cua-confirmation", "failure", "result", "info"]),
  botId: Schema.optionalKey(T3BotId),
  endpointId: Schema.optionalKey(EndpointId),
  title: Name,
  body: Schema.String,
  status: Schema.Literals(["pending", "approved", "denied", "resolved", "dismissed"]),
  read: Schema.Boolean,
  payload: Schema.Json,
  createdAt: Timestamp,
  resolvedAt: Schema.optionalKey(Timestamp),
});
export type BotInboxItem = typeof BotInboxItem.Type;
