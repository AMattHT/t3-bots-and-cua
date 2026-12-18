import * as Schema from "effect/Schema";

export class CuaError extends Schema.TaggedError<CuaError>()("CuaError", {
  stage: Schema.Literals([
    "unavailable",
    "action",
    "timeout",
    "response",
    "private-mode",
    "invalid-input",
    "phase",
    "confirmation",
    "stopped",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
