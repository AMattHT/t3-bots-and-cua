import * as Schema from "effect/Schema";
export const Name = Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(256));
export type Name = typeof Name.Type;
export const EndpointId = Name.pipe(Schema.brand("EndpointId"));
export type EndpointId = typeof EndpointId.Type;
export const T3BotId = Name.pipe(Schema.brand("T3BotId"));
export type T3BotId = typeof T3BotId.Type;
export const CuaSessionId = Name.pipe(Schema.brand("CuaSessionId"));
export type CuaSessionId = typeof CuaSessionId.Type;
export const Timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/),
);
export type Timestamp = typeof Timestamp.Type;
export const NonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export type NonNegative = typeof NonNegative.Type;
