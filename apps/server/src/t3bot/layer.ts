import { EnvironmentId } from "@t3tools/contracts";
import * as EndpointRuntime from "@t3tools/endpoint-runtime/EndpointRuntime";
import {
  LinkedEnvironmentTransport,
  TrustedAgents,
  EndpointDriverError,
  type Execution,
} from "@t3tools/endpoint-runtime/drivers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Endpoint, EndpointCommandRun } from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as T3BotDatabase from "./T3BotDatabase.ts";
import * as T3BotService from "./T3BotService.ts";

const decodeTrust = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);
const trust = Layer.effect(
  TrustedAgents,
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const agents = decodeTrust(env.T3BOT_TRUSTED_AGENTS ?? "{}");
    if (agents._tag === "None") {
      yield* Effect.logWarning("Invalid T3BOT_TRUSTED_AGENTS map. Remote agents disabled.");
      return new Map<string, string>();
    }
    return new Map(Object.entries(agents.value));
  }),
);

const linked = Layer.effect(
  LinkedEnvironmentTransport,
  Effect.gen(function* () {
    const peer = yield* PeerMcpClient.PeerMcpClient;
    const call = Effect.fn("T3Bot.peer")(function* <S extends Schema.Decoder<unknown>>(
      endpoint: Endpoint,
      args: Record<string, unknown>,
      success: S,
    ) {
      if (endpoint.connection.transport !== "linked-environment")
        return yield* new EndpointDriverError({ stage: "transport" });
      return yield* peer
        .call({
          environmentId: EnvironmentId.make(endpoint.connection.environmentId),
          tool: "t3bot_endpoint",
          arguments: { ...args, endpointId: "local" },
          limits: { runtimeMode: "full-access", interactionMode: "default" },
          success,
        })
        .pipe(
          Effect.mapError(
            (cause) => new EndpointDriverError({ stage: "linked-environment", cause }),
          ),
        );
    });
    const probe = Effect.fn("T3Bot.peerProbe")(function* (endpoint: Endpoint) {
      const { result } = yield* call(
        endpoint,
        { action: "probe" },
        Schema.Struct({ result: Endpoint }),
      );
      const { os, arch, capabilities, health } = result;
      return { os, arch, capabilities, health };
    });
    const execute = Effect.fn("T3Bot.peerExecute")(function* ({
      endpoint,
      request,
      output,
    }: Execution) {
      const { botId: _, ...command } = request;
      const { result } = yield* call(
        endpoint,
        { ...command, action: "exec" },
        Schema.Struct({ result: EndpointCommandRun }),
      );
      if (result.status === "pending-approval") {
        yield* call(
          endpoint,
          { action: "cancel", runId: result.id },
          Schema.Struct({ result: EndpointCommandRun }),
        );
        return yield* new EndpointDriverError({ stage: "peer-approval-required" });
      }
      if (result.status === "timed-out") return "timed-out" as const;
      if (result.exitCode === undefined)
        return yield* new EndpointDriverError({ stage: "peer-result" });
      output("stdout", result.outputTail);
      return result.exitCode;
    });
    return LinkedEnvironmentTransport.of({ probe, execute });
  }),
);
export const layer = T3BotService.layer.pipe(
  Layer.provide(T3BotDatabase.layer),
  Layer.provide(EndpointRuntime.layer.pipe(Layer.provide([linked, trust]))),
);
