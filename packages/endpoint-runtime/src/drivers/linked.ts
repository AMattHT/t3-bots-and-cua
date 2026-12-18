import { nativeCua } from "./nativeCua.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Endpoint } from "@t3tools/t3bot-contracts/endpoint";
import {
  boundedExecution,
  EndpointDriverError,
  type EndpointDriver,
  type Execution,
} from "./types.ts";
export class LinkedEnvironmentTransport extends Context.Service<
  LinkedEnvironmentTransport,
  Pick<EndpointDriver, "probe" | "execute">
>()("@t3tools/endpoint-runtime/drivers/linked/LinkedEnvironmentTransport") {}
export const LinkedEnvironmentEndpointDriver = Effect.gen(function* () {
  const transport = yield* Effect.serviceOption(LinkedEnvironmentTransport);
  const bridge = Effect.fn("LinkedEnvironmentEndpointDriver.bridge")(function* (
    endpoint: Endpoint,
  ) {
    if (endpoint.connection.transport !== "linked-environment" || transport._tag === "None")
      return yield* new EndpointDriverError({ stage: "linked-environment" });
    return transport.value;
  });
  const execute = Effect.fn("LinkedEnvironmentEndpointDriver.execute")(function* (
    input: Execution,
  ) {
    return yield* (yield* bridge(input.endpoint)).execute(input);
  }, boundedExecution);
  const { openCuaAdapter, capabilities } = nativeCua(execute);
  const probe = Effect.fn("LinkedEnvironmentEndpointDriver.probe")(function* (endpoint: Endpoint) {
    const result = yield* (yield* bridge(endpoint)).probe(endpoint);
    const cua = yield* capabilities({ ...endpoint, os: result.os });
    return { ...result, capabilities: { ...result.capabilities, ...cua } };
  });
  return { execute, probe, openCuaAdapter } satisfies EndpointDriver;
});
