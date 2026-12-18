import type { CuaAdapter } from "@t3tools/t3-cua/controller";
import {
  EndpointArch,
  EndpointCapabilities,
  EndpointHealth,
  EndpointOs,
  type Endpoint,
  type EndpointCommandRunId,
  type EndpointExecRequest,
} from "@t3tools/t3bot-contracts/endpoint";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { OutputSink } from "../outputBuffer.ts";
export class EndpointDriverError extends Schema.TaggedError<EndpointDriverError>()(
  "EndpointDriverError",
  {
    stage: Schema.String,
    status: Schema.optionalKey(Schema.Int),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}
export const EndpointProbe = Schema.Struct({
  os: EndpointOs,
  arch: EndpointArch,
  capabilities: EndpointCapabilities,
  health: EndpointHealth,
});
export type EndpointProbe = typeof EndpointProbe.Type;
export interface Execution {
  endpoint: Endpoint;
  request: EndpointExecRequest;
  runId: EndpointCommandRunId;
  output: OutputSink;
}
export interface EndpointDriver {
  probe: (endpoint: Endpoint) => Effect.Effect<EndpointProbe, EndpointDriverError>;
  execute: (execution: Execution) => Effect.Effect<number | "timed-out", EndpointDriverError>;
  openCuaAdapter: (
    endpoint: Endpoint,
  ) => Effect.Effect<CuaAdapter, EndpointDriverError, Scope.Scope>;
}

export function boundedExecution<E>(
  effect: Effect.Effect<number | "timed-out", E>,
  { endpoint, request }: Execution,
) {
  return effect.pipe(
    Effect.timeoutOrElse({
      duration: Math.min(
        request.timeoutMs ?? endpoint.policy.commandTimeoutMs,
        endpoint.policy.commandTimeoutMs,
        600000,
      ),
      orElse: () => Effect.succeed("timed-out" as const),
    }),
  );
}
