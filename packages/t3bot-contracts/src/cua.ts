import * as Schema from "effect/Schema";
import { EndpointId, T3BotId, CuaSessionId, Name, NonNegative, Timestamp } from "./base.ts";
export { CuaSessionId };
export const CuaMode = Schema.Literals(["act", "dry", "guide"]);
export type CuaMode = typeof CuaMode.Type;
export const CuaControlStyle = Schema.Literals(["drive", "plan"]);
export type CuaControlStyle = typeof CuaControlStyle.Type;
export const CuaPhase = Schema.Literals([
  "idle",
  "starting",
  "running",
  "paused",
  "waiting-confirmation",
  "completed",
  "stopped",
  "failed",
]);
export type CuaPhase = typeof CuaPhase.Type;
export const CuaStepOutcome = Schema.Literals([
  "pending",
  "ran",
  "not_run",
  "stopped_by_user",
  "failed",
  "no_task",
  "no_answer",
]);
export type CuaStepOutcome = typeof CuaStepOutcome.Type;

export const CuaBackend = Schema.Literals([
  "native-windows",
  "native-linux-x11",
  "native-macos",
  "remote-agent",
  "demo",
]);
export type CuaBackend = typeof CuaBackend.Type;
export const CuaModelSelection = Schema.Struct({
  providerInstanceId: Name,
  model: Name,
  options: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean])),
  ),
});
export type CuaModelSelection = typeof CuaModelSelection.Type;
export const CuaModelRecommendation = Schema.Struct({
  providerInstanceId: Schema.optionalKey(Name),
  driverKind: Name,
  providerDisplayName: Name,
  model: Name,
  label: Name,
  tier: Schema.Literals(["best-overall", "fast-vision", "high-reasoning", "local", "available"]),
  estimatedSpeed: Schema.Literals(["ultra-fast", "fast", "balanced", "deep"]),
  score: Schema.Int,
  available: Schema.Boolean,
  recommended: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
});
export type CuaModelRecommendation = typeof CuaModelRecommendation.Type;
const range = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const coordinate = range(-65535, 65535);
const point = { x: coordinate, y: coordinate };
const key = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_]{1,32}$/));
const appName = Name.check(Schema.isPattern(/^[^\0\r\n]+$/));
export const CuaAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("observe"),
    includeAccessibility: Schema.optionalKey(Schema.Boolean),
    maxWidth: Schema.optionalKey(range(1, 4096)),
  }),
  Schema.Struct({ type: Schema.Literal("list_apps") }),
  Schema.Struct({ type: Schema.Literal("focus_app"), app: appName }),
  Schema.Struct({
    type: Schema.Literal("click"),
    ...point,
    button: Schema.optionalKey(Schema.Literals(["left", "right", "middle"])),
    clicks: Schema.optionalKey(Schema.Literals([1, 2])),
  }),
  Schema.Struct({ type: Schema.Literal("move"), ...point }),
  Schema.Struct({
    type: Schema.Literal("drag"),
    fromX: coordinate,
    fromY: coordinate,
    toX: coordinate,
    toY: coordinate,
  }),
  Schema.Struct({
    type: Schema.Literal("scroll"),
    ...point,
    deltaX: range(-100, 100),
    deltaY: range(-100, 100),
  }),
  Schema.Struct({
    type: Schema.Literal("type"),
    text: Schema.String.check(Schema.isPattern(/^[^\0]*$/), Schema.isMaxLength(1024)),
  }),
  Schema.Struct({
    type: Schema.Literal("keypress"),
    keys: Schema.Array(key).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  }),
  Schema.Struct({ type: Schema.Literal("wait"), ms: range(0, 30000) }),
]);
export type CuaAction = typeof CuaAction.Type;
const privateModeApp = Schema.optionalKey(Schema.NullOr(appName));
const cuaModelSelection = Schema.optionalKey(CuaModelSelection);
export const CuaSafetyPolicy = Schema.Struct({
  mode: CuaMode,
  privateModeApp,
  cuaModelSelection,
  askBeforeEveryAction: Schema.Boolean,
  askBeforeRiskySteps: Schema.Boolean,
  pauseOnUserInput: Schema.Boolean,
  appNotes: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});
export type CuaSafetyPolicy = typeof CuaSafetyPolicy.Type;
const text = Schema.String.check(Schema.isMaxLength(32768));
export const CuaPlanStep = Schema.Struct({ title: Name, action: CuaAction });
export type CuaPlanStep = typeof CuaPlanStep.Type;
export const CuaStart = Schema.Struct({
  goal: text.check(Schema.isPattern(/\S/)),
  mode: CuaMode,
  safetyPolicy: CuaSafetyPolicy,
  cuaModelSelection,
});
export type CuaStart = typeof CuaStart.Type;
export const CuaPlan = Schema.Struct({
  ...CuaStart.fields,
  steps: Schema.Array(CuaPlanStep).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type CuaPlan = typeof CuaPlan.Type;
const caption = Schema.String.check(Schema.isMaxLength(1024));
export const CuaObservation = Schema.Struct({
  screenResolution: Schema.optionalKey(
    Schema.Struct({ width: range(1, 65536), height: range(1, 65536) }),
  ),
  activeApp: Schema.optionalKey(caption),
  activeWindow: Schema.optionalKey(caption),
  windows: Schema.optionalKey(
    Schema.Array(Schema.Struct({ app: caption, title: caption })).check(Schema.isMaxLength(64)),
  ),
  accessibility: Schema.optionalKey(text),
  screenshotBase64: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(2 * 1024 * 1024),
      Schema.isPattern(/^[a-zA-Z0-9+/]+={0,2}$/),
    ),
  ),
  screenshotMimeType: Schema.optionalKey(Schema.Literals(["image/png", "image/jpeg"])),
});
export type CuaObservation = typeof CuaObservation.Type;
export const CuaStepEvent = Schema.Struct({
  stepId: Name,
  timestamp: Timestamp,
  sessionId: CuaSessionId,
  seq: NonNegative,
  title: text,
  action: Schema.optionalKey(CuaAction),
  outcome: CuaStepOutcome,
  riskFlagged: Schema.Boolean,
  note: Schema.optionalKey(text),
  ...CuaObservation.fields,
});
export type CuaStepEvent = typeof CuaStepEvent.Type;
const owner = { endpointId: EndpointId, botId: Schema.optionalKey(T3BotId) };
export const CuaConfirmRequest = Schema.Struct({
  ...owner,
  confirmId: Name,
  sessionId: CuaSessionId,
  title: text,
  reason: text,
  action: Schema.optionalKey(CuaAction),
  createdAt: Timestamp,
});
export type CuaConfirmRequest = typeof CuaConfirmRequest.Type;
export const CuaConfirmDecision = Schema.Struct({
  confirmId: Name,
  allow: Schema.Boolean,
  note: Schema.optionalKey(text),
});
export type CuaConfirmDecision = typeof CuaConfirmDecision.Type;
export const CuaSession = Schema.Struct({
  ...owner,
  id: CuaSessionId,
  style: CuaControlStyle,
  cuaModelSelection,
  mode: CuaMode,
  phase: CuaPhase,
  goal: text,
  privateModeApp,
  steps: Schema.Array(CuaStepEvent).check(Schema.isMaxLength(100)),
  pendingConfirmation: Schema.optionalKey(CuaConfirmRequest),
  summary: Schema.optionalKey(text),
  failure: Schema.optionalKey(text),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Schema.optionalKey(Timestamp),
});
export type CuaSession = typeof CuaSession.Type;
