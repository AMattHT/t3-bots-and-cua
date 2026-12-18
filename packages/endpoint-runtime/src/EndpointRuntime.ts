import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  EndpointCommandRunId,
  type Endpoint,
  type EndpointCommandRun,
  type EndpointExecChunk,
  type EndpointExecRequest,
  type EndpointTransport,
} from "@t3tools/t3bot-contracts/endpoint";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  LocalEndpointDriver,
  SshEndpointDriver,
  LinkedEnvironmentEndpointDriver,
  RemoteAgentEndpointDriver,
  EndpointDriverError,
  type EndpointDriver,
} from "./drivers.ts";
import { resolveShell } from "./drivers/process.ts";
import { evaluateExecutionPolicy, redactTerminalOutput } from "./policy.ts";
import { OutputBuffer, redactingSink } from "./outputBuffer.ts";

export interface ExecutionOptions {
  readonly approved?: boolean;
  readonly onChunk?: (chunk: EndpointExecChunk) => void;
  readonly onStarted?: (runId: EndpointCommandRunId) => void;
}
export class EndpointRuntime extends Context.Service<
  EndpointRuntime,
  {
    readonly probe: EndpointDriver["probe"];
    readonly execute: (
      endpoint: Endpoint,
      request: EndpointExecRequest,
      options?: ExecutionOptions,
    ) => Effect.Effect<EndpointCommandRun, EndpointDriverError>;
    readonly cancelRun: (runId: EndpointCommandRunId) => Effect.Effect<boolean>;
    readonly openCuaAdapter: EndpointDriver["openCuaAdapter"];
  }
>()("@t3tools/endpoint-runtime/EndpointRuntime") {}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const make = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const drivers: Record<EndpointTransport, EndpointDriver> = {
    local: yield* LocalEndpointDriver,
    ssh: yield* SshEndpointDriver,
    "linked-environment": yield* LinkedEnvironmentEndpointDriver,
    "remote-agent": yield* RemoteAgentEndpointDriver,
  };
  const queues = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();
  const runs = new Map<EndpointCommandRunId, Deferred.Deferred<void>>();
  const probe = Effect.fn("EndpointRuntime.probe")(function* (endpoint: Endpoint) {
    const start = yield* Clock.currentTimeMillis;
    const result = yield* drivers[endpoint.connection.transport].probe(endpoint);
    const end = yield* Clock.currentTimeMillis;
    return {
      ...result,
      health: { ...result.health, lastCheckedAt: iso(end), latencyMs: Math.max(0, end - start) },
    };
  });
  const cancelRun = Effect.fn("EndpointRuntime.cancelRun")(function* (id: EndpointCommandRunId) {
    const signal = runs.get(id);
    return signal ? yield* Deferred.succeed(signal, undefined) : false;
  });
  const openCuaAdapter = Effect.fn("EndpointRuntime.openCuaAdapter")(function* (
    endpoint: Endpoint,
  ) {
    if (!endpoint.capabilities.cua)
      return yield* new EndpointDriverError({ stage: "cua-disabled" });
    return yield* drivers[endpoint.connection.transport].openCuaAdapter(endpoint);
  });
  const execute = Effect.fn("EndpointRuntime.execute")(function* (
    endpoint: Endpoint,
    request: EndpointExecRequest,
    { approved, onChunk, onStarted }: ExecutionOptions = {},
  ) {
    const { decision, riskLevel, reasons } = evaluateExecutionPolicy(endpoint, request);
    const id = EndpointCommandRunId.make(SecureRandom.uuidV4Unsafe());
    const { connection, policy } = endpoint;
    const token =
      connection.transport === "remote-agent" && connection.authTokenEnvVar
        ? env[connection.authTokenEnvVar]
        : undefined;
    const secrets = token ? [token] : [];
    const cwd = request.cwd ?? policy.defaultCwd;
    const fallback = connection.transport === "local" ? connection.defaultShell : undefined;
    const shell = resolveShell(
      connection.transport === "ssh" ? (connection.remoteOs ?? endpoint.os) : endpoint.os,
      request.shell && request.shell !== "auto" ? request.shell : fallback,
    );
    const start = yield* Clock.currentTimeMillis;
    const base = {
      id,
      endpointId: endpoint.id,
      ...(request.botId ? { botId: request.botId } : {}),
      command: redactTerminalOutput(request.command, secrets),
      shell,
      ...(cwd ? { cwd } : {}),
      riskLevel,
      riskReasons: reasons,
      startedAt: iso(start),
      outputTail: "",
      truncated: false,
    };
    if (decision === "deny" || (decision === "require-approval" && approved !== true))
      return {
        ...base,
        status: decision === "deny" ? ("denied" as const) : ("pending-approval" as const),
      };
    const limit = policy.maxConcurrency;
    const timeoutMs = Math.min(
      request.timeoutMs ?? policy.commandTimeoutMs,
      policy.commandTimeoutMs,
      600000,
    );
    const queue = queues.get(endpoint.id) ?? { semaphore: Semaphore.makeUnsafe(limit), users: 0 };
    queue.users++;
    queues.set(endpoint.id, queue);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (--queue.users === 0) queues.delete(endpoint.id);
      }),
    );
    yield* queue.semaphore.resize(limit);
    const run = Effect.gen(function* () {
      const cancel = yield* Deferred.make<void>();
      runs.set(id, cancel);
      yield* Effect.addFinalizer(() => Effect.sync(() => runs.delete(id)));
      let seq = 0;
      const buffer = new OutputBuffer((stream, data) =>
        onChunk?.({
          runId: id,
          endpointId: endpoint.id,
          stream,
          data,
          seq: ++seq,
          timestamp: DateTime.formatIso(DateTime.nowUnsafe()),
        }),
      );
      const sink = redactingSink(buffer.append, secrets);
      const command = drivers[connection.transport].execute({
        endpoint,
        runId: id,
        request: { ...request, shell, timeoutMs, ...(cwd ? { cwd } : {}) },
        output: sink.append,
      });
      onStarted?.(id);
      if (onChunk) yield* Effect.forkScoped(buffer.pump());
      const result = yield* Effect.raceFirst(
        command.pipe(
          Effect.map((code) =>
            code === "timed-out"
              ? { status: code }
              : {
                  status: code === 0 ? ("completed" as const) : ("failed" as const),
                  exitCode: code,
                },
          ),
        ),
        Deferred.await(cancel).pipe(Effect.as({ status: "cancelled" as const })),
      );
      sink.finish();
      buffer.flush();
      const end = yield* Clock.currentTimeMillis;
      return {
        ...base,
        ...result,
        ...buffer.snapshot(),
        truncated: buffer.truncated || sink.truncated,
        finishedAt: iso(end),
        durationMs: Math.max(0, end - start),
      };
    });
    return yield* queue.semaphore.withPermit(Effect.scoped(run));
  }, Effect.scoped);
  return EndpointRuntime.of({ probe, execute, cancelRun, openCuaAdapter });
});
export const layer = Layer.effect(EndpointRuntime, make);
