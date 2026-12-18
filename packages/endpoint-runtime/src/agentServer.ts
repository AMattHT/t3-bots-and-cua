// oxlint-disable effecttsgo/node-builtin-import -- The Node HTTP transport owns the TLS socket and constant-time credential comparison.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { sanitizeObservation, type DesktopBackend } from "@t3tools/t3-cua/backend";
import { CuaAction, CuaSafetyPolicy } from "@t3tools/t3bot-contracts/cua";
import {
  EndpointCommandRunId,
  EndpointExecRequest,
  EndpointId,
  type Endpoint,
} from "@t3tools/t3bot-contracts/endpoint";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import { makeLocalEndpointDriver } from "./drivers/local.ts";
import { EndpointDriverError } from "./drivers/types.ts";

const decodeCommand = Schema.decodeUnknownOption(
  Schema.Struct({
    ...EndpointExecRequest.fields,
    runId: EndpointCommandRunId,
  }),
);
const decodeDesktop = Schema.decodeUnknownOption(
  Schema.Struct({
    action: Schema.Union([
      CuaAction,
      Schema.Struct({ type: Schema.Literals(["probe", "foreground"]) }),
    ]),
    privateModeApp: CuaSafetyPolicy.fields.privateModeApp,
  }),
);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest();
const empty = (status: number) => Response.empty({ status });
const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "no-store" } });

export interface EndpointAgentOptions {
  readonly token: string;
  readonly host?: string;
  readonly port?: number;
  readonly tls?: { readonly cert: string; readonly key: string };
  readonly desktop?: DesktopBackend;
}

export const createEndpointAgentServer = Effect.fn("EndpointAgent.start")(function* ({
  token,
  host = "127.0.0.1",
  port = 4789,
  tls,
  desktop,
}: EndpointAgentOptions) {
  if (!token || !/^[\x21-\x7e]+$/.test(token))
    return yield* new EndpointDriverError({ stage: "agent-credential" });
  if (!tls && host !== "127.0.0.1")
    return yield* new EndpointDriverError({ stage: "agent-tls-required" });
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    return yield* new EndpointDriverError({ stage: "agent-port" });
  const auth = digest("Bearer " + token);
  const driver = yield* makeLocalEndpointDriver(desktop);
  const time = DateTime.formatIso(DateTime.nowUnsafe());
  const endpoint: Endpoint = {
    id: EndpointId.make("local"),
    name: "Interactive desktop",
    os: driver.os,
    arch: "unknown",
    connection: { transport: "local" },
    health: { status: "unknown" },
    capabilities: { terminal: true, shells: [], cua: false, cuaAvailable: false, cuaModes: [] },
    policy: {
      approvalMode: "auto",
      maxConcurrency: 2,
      commandTimeoutMs: 600000,
      allowedCommandPrefixes: [],
      blockedCommandPatterns: [],
    },
    createdAt: time,
    updatedAt: time,
  };
  const backend = driver.desktop(endpoint);
  const screen = yield* Semaphore.make(1);
  const runs = new Map<string, Deferred.Deferred<void>>();
  const handle = Effect.gen(function* () {
    const req = yield* Request.HttpServerRequest;
    if (!NodeCrypto.timingSafeEqual(auth, digest(req.headers.authorization ?? "")))
      return empty(401);
    if (req.method === "GET" && req.url === "/health")
      return yield* json(yield* screen.withPermit(driver.probe(endpoint)));
    if (req.method !== "POST") return empty(404);
    const cancel = /^\/v1\/exec\/([^/]+)\/cancel$/.exec(req.url);
    if (cancel) {
      const signal = runs.get(cancel[1]!);
      if (signal) yield* Deferred.succeed(signal, undefined);
      return empty(204);
    }
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") return empty(415);
    const body = yield* req.json.pipe(Effect.option);
    if (body._tag === "None") return empty(400);
    if (req.url === "/v1/exec") {
      const decoded = decodeCommand(body.value);
      if (decoded._tag === "None") return empty(400);
      const { runId, ...request } = decoded.value;
      if (!runId.isWellFormed()) return empty(400);
      const key = encodeURIComponent(runId);
      if (runs.has(key)) return empty(409);
      if (runs.size >= endpoint.policy.maxConcurrency) return empty(429);
      const cancel = Deferred.makeUnsafe<void>();
      runs.set(key, cancel);
      yield* Effect.addFinalizer(() => Effect.sync(() => runs.delete(key)));
      const stream = Stream.callback<string, EndpointDriverError>(
        (queue) =>
          Effect.gen(function* () {
            const exitCode = yield* Effect.raceFirst(
              driver.execute({
                endpoint,
                request,
                runId,
                output: (stream, data) => {
                  if (!Queue.offerUnsafe(queue, encode({ runId, stream, data }) + "\n"))
                    Deferred.doneUnsafe(cancel, Effect.void);
                },
              }),
              Deferred.await(cancel).pipe(Effect.as(130)),
            );
            yield* Queue.offer(
              queue,
              encode({ runId, exitCode: exitCode === "timed-out" ? 124 : exitCode }) + "\n",
            );
            yield* Queue.end(queue);
          }),
        { bufferSize: 16 },
      );
      return Response.stream(stream.pipe(Stream.encodeText), {
        contentType: "application/x-ndjson",
        headers: { "cache-control": "no-store" },
      });
    }
    const decoded = decodeDesktop(body.value);
    if (decoded._tag === "None" || decoded.value.action.type === "wait") return empty(400);
    const action = decoded.value.action;
    const app = decoded.value.privateModeApp ?? undefined;
    const method =
      action.type === "observe" || action.type === "foreground" || action.type === "probe"
        ? action.type
        : "act";
    if (req.url !== "/v1/cua/" + method) return empty(404);
    const result = yield* screen.withPermit(backend.run(action, app));
    return yield* json(sanitizeObservation(result, app));
  }).pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(512)),
    Effect.orElseSucceed(() => empty(502)),
    Effect.interruptible,
  );
  const options = { requestTimeout: 15000, headersTimeout: 10000 };
  const listener = yield* Effect.try({
    try: () =>
      tls ? NodeHttps.createServer({ ...options, ...tls }) : NodeHttp.createServer(options),
    catch: () => new EndpointDriverError({ stage: "agent-tls" }),
  });
  listener.maxConnections = 32;
  const server = yield* NodeHttpServer.make(() => listener, {
    host,
    port,
    disablePreemptiveShutdown: true,
  });
  yield* server.serve(handle);
  if (!("port" in server.address))
    return yield* new EndpointDriverError({ stage: "agent-address" });
  return { host, port: server.address.port };
});

if (import.meta.main) {
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const fs = yield* FileSystem.FileSystem;
    const token = env.T3BOT_AGENT_TOKEN ?? "";
    delete env.T3BOT_AGENT_TOKEN;
    const cert = env.T3BOT_AGENT_TLS_CERT;
    const key = env.T3BOT_AGENT_TLS_KEY;
    if (!!cert !== !!key) return yield* new EndpointDriverError({ stage: "agent-tls" });
    const server = yield* createEndpointAgentServer({
      token,
      host: env.T3BOT_AGENT_HOST ?? "127.0.0.1",
      port: Number(env.T3BOT_AGENT_PORT ?? 4789),
      ...(cert && key
        ? { tls: { cert: yield* fs.readFileString(cert), key: yield* fs.readFileString(key) } }
        : {}),
    });
    yield* Effect.logInfo(
      "Interactive endpoint agent listening on " + server.host + ":" + server.port,
    );
    return yield* Effect.never;
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
