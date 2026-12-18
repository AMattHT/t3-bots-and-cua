// oxlint-disable effecttsgo/node-builtin-import -- Pin DNS validation to the socket lookup and reject redirects before sending credentials.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CuaController } from "@t3tools/t3-cua/controller";
import { lineReader, isMessage, type Message } from "./ndjson.ts";
import { CuaError, parseObservation, type DesktopOperation } from "@t3tools/t3-cua/backend";
import { redactTree } from "@t3tools/t3-cua/safety";
import { AgentBaseUrl, type Endpoint } from "@t3tools/t3bot-contracts/endpoint";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  boundedExecution,
  EndpointDriverError,
  EndpointProbe,
  type EndpointDriver,
  type Execution,
} from "./types.ts";

// Server-owned origin → secret reference. Endpoint input alone cannot redirect a credential.
export const TrustedAgents = Context.Reference<ReadonlyMap<string, string>>(
  "@t3tools/endpoint-runtime/drivers/remoteAgent/TrustedAgents",
  { defaultValue: () => new Map() },
);
const validBase = Schema.is(AgentBaseUrl);
const decodeHealth = Schema.decodeUnknownOption(EndpointProbe);
const isDriverError = Schema.is(EndpointDriverError);
function permittedAddress(address: string) {
  return NodeNet.isIPv4(address) && !/^(?:0\.|169\.254\.|127\.|22[4-9]\.|2[3-5]\d\.)/.test(address);
}
function client(origin: string, token: string) {
  const url = new URL(origin);
  const local = url.hostname === "127.0.0.1";
  return (
    path: string,
    signal: AbortSignal,
    body?: Message,
    onMessage?: (message: Message) => void,
    timeoutMs = 10000,
  ) =>
    new Promise<Message>((resolve, reject) => {
      const request = url.protocol === "https:" ? NodeHttps.request : NodeHttp.request;
      const req = request(
        new URL(path.slice(1), url),
        {
          method: body ? "POST" : "GET",
          agent: false,
          family: 4,
          signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(605000, timeoutMs))]),
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            Accept: "application/json, application/x-ndjson",
          },
          lookup: (host, _options, callback) =>
            NodeDns.lookup(host, { family: 4 }, (error, address) => {
              if (error || (!local && !permittedAddress(address)))
                return callback(
                  error ?? new EndpointDriverError({ stage: "agent-address" }),
                  "",
                  4,
                );
              callback(null, address, 4);
            }),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            res.destroy();
            reject(new EndpointDriverError({ stage: "agent-response", status }));
            return;
          }
          let result: Message = {};
          const json = res.headers["content-type"]?.split(";")[0]?.trim() === "application/json";
          const limit = path.startsWith("/v1/cua/") ? 3 * 1024 * 1024 : 512 * 1024;
          const chunks: Buffer[] = [];
          let size = 0;
          let pending = false;
          let seen = false;
          const consume = (message: Message) => {
            seen = true;
            if (onMessage) onMessage(message);
            else result = message;
          };
          const read = lineReader(consume, limit);
          res.on("data", (chunk: Buffer) => {
            try {
              if (json) {
                size += chunk.length;
                if (size > limit) throw new EndpointDriverError({ stage: "agent-size" });
                chunks.push(chunk);
                return;
              }
              read(chunk);
              pending = chunk.at(-1) !== 10;
            } catch {
              res.destroy();
              reject(new EndpointDriverError({ stage: "agent-payload" }));
            }
          });
          res.once("error", reject);
          res.once("end", () => {
            try {
              if (json && size) {
                const parsed: unknown = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
                if (!isMessage(parsed)) throw new EndpointDriverError({ stage: "agent-json" });
                consume(parsed);
              }
              if (pending) read(Buffer.from("\n"));
              if (!seen && !path.endsWith("/cancel"))
                throw new EndpointDriverError({ stage: "empty-response" });
              resolve(result);
            } catch {
              reject(new EndpointDriverError({ stage: "agent-payload" }));
            }
          });
        },
      );
      req.once("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
}
export const RemoteAgentEndpointDriver = Effect.gen(function* () {
  const trusted = yield* TrustedAgents;
  const env = yield* HostProcess.Environment;
  const connect = Effect.fn("RemoteAgentEndpointDriver.connect")(function* (endpoint: Endpoint) {
    const config = endpoint.connection;
    if (config.transport !== "remote-agent" || config.tlsVerify === false)
      return yield* new EndpointDriverError({ stage: "agent-transport" });
    const url = URL.parse(config.baseUrl);
    if (
      !url ||
      url.username ||
      url.password ||
      !validBase(config.baseUrl) ||
      url.search ||
      url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
      (NodeNet.isIP(url.hostname) &&
        url.hostname !== "127.0.0.1" &&
        !permittedAddress(url.hostname)) ||
      !config.authTokenEnvVar ||
      (trusted.get(url.href.replace(/\/$/, "")) ?? trusted.get(url.origin)) !==
        config.authTokenEnvVar
    )
      return yield* new EndpointDriverError({ stage: "untrusted-agent" });
    const token = env[config.authTokenEnvVar];
    if (!token || /\s/.test(token))
      return yield* new EndpointDriverError({ stage: "agent-credential" });
    return { request: client(url.href.replace(/\/?$/, "/"), token), token };
  });
  const probe = Effect.fn("RemoteAgentEndpointDriver.probe")(function* (endpoint: Endpoint) {
    const { request, token } = yield* connect(endpoint);
    const data = yield* Effect.tryPromise({
      try: (signal) => request("/health", signal),
      catch: (cause) =>
        isDriverError(cause) ? cause : new EndpointDriverError({ stage: "health", cause }),
    });
    const result = decodeHealth(redactTree(data, [token]));
    if (result._tag === "None") return yield* new EndpointDriverError({ stage: "health-schema" });
    return {
      ...result.value,
      capabilities: { ...result.value.capabilities, cuaBackend: "remote-agent" as const },
    };
  });
  const execute = Effect.fn("RemoteAgentEndpointDriver.execute")(function* ({
    endpoint,
    request: input,
    output,
    runId,
  }: Execution) {
    const { request, token } = yield* connect(endpoint);
    const cancel = Effect.tryPromise({
      try: (signal) =>
        request("/v1/exec/" + encodeURIComponent(runId) + "/cancel", signal, {}, undefined, 3000),
      catch: (cause) => new EndpointDriverError({ stage: "agent-cancel", cause }),
    });
    let exitCode: number | undefined;
    const consume = (message: Message) => {
      if (message.runId !== undefined && message.runId !== runId)
        throw new EndpointDriverError({ stage: "agent-run" });
      if (
        (message.stream === "stdout" || message.stream === "stderr") &&
        typeof message.data === "string"
      )
        output(message.stream, message.data.replaceAll(token, "[redacted]"));
      for (const stream of ["stdout", "stderr"] as const) {
        const data = message[stream];
        if (typeof data === "string") output(stream, data.replaceAll(token, "[redacted]"));
      }
      if (typeof message.exitCode === "number" && Number.isInteger(message.exitCode))
        exitCode = message.exitCode;
    };
    yield* Effect.tryPromise({
      try: (signal) =>
        request(
          "/v1/exec",
          signal,
          { ...input, runId },
          consume,
          (input.timeoutMs ?? endpoint.policy.commandTimeoutMs) + 5000,
        ),
      catch: (cause) =>
        isDriverError(cause) ? cause : new EndpointDriverError({ stage: "agent-exec", cause }),
    }).pipe(
      Effect.onInterrupt(() => Effect.ignore(cancel)),
      Effect.tapError(() => Effect.ignore(cancel)),
    );
    if (exitCode === undefined) return yield* new EndpointDriverError({ stage: "agent-exit" });
    return exitCode;
  }, boundedExecution);
  const openCuaAdapter = Effect.fn("RemoteAgentEndpointDriver.openCuaAdapter")(function* (
    endpoint: Endpoint,
  ) {
    const { request, token } = yield* connect(endpoint);
    const adapter = new CuaController(
      {
        kind: "remote-agent",
        run: Effect.fn("RemoteAgentEndpointDriver.desktop")(function* (
          action: DesktopOperation,
          privateModeApp?: string,
        ) {
          const method =
            action.type === "observe" || action.type === "probe" || action.type === "foreground"
              ? action.type
              : "act";
          return yield* Effect.tryPromise({
            try: async (signal) => {
              const data = await request(
                "/v1/cua/" + method,
                signal,
                { action, privateModeApp },
                undefined,
                30000,
              );
              if (data.available === false || data.ok === false || data.error)
                throw new CuaError({ stage: "action" });
              return parseObservation(redactTree(data, [token]));
            },
            catch: () => new CuaError({ stage: "action" }),
          });
        }),
      },
      { endpointId: endpoint.id },
    );
    yield* Effect.addFinalizer(() => adapter.close());
    return adapter;
  });
  return { probe, execute, openCuaAdapter } satisfies EndpointDriver;
});
