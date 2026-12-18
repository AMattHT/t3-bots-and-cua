import * as EndpointRuntime from "@t3tools/endpoint-runtime/EndpointRuntime";
import { evaluateExecutionPolicy } from "@t3tools/endpoint-runtime/policy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { redactSecrets } from "@t3tools/t3-cua/safety";
import type { T3BotInputs } from "@t3tools/contracts";
import * as B from "@t3tools/t3bot-contracts/index";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { now, encode } from "./T3BotDatabase.ts";
import * as T3BotStore from "./T3BotStore.ts";
import { T3BotValidationError } from "./errors.ts";

const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(B.EndpointExecRequest));
export const make = Effect.gen(function* () {
  const runtime = yield* EndpointRuntime.EndpointRuntime;
  const env = yield* HostProcess.Environment;
  const { sql, commands, endpoints, saveInbox, resolve, assignedBot, history } =
    yield* T3BotStore.T3BotStore;
  const outputHub = yield* PubSub.sliding<B.EndpointExecChunk>(128);
  yield* Effect.addFinalizer(() => PubSub.shutdown(outputHub));
  const active = new Map<B.EndpointCommandRunId, B.EndpointCommandRunId>();
  const load = Effect.fn("T3BotTerminal.load")(function* (request: B.EndpointExecRequest) {
    const endpoint = yield* endpoints.get(request.endpointId);
    const bot = yield* assignedBot(endpoint.id, request.botId, "terminal");
    if (
      !bot ||
      endpoint.policy.approvalMode === "read-only" ||
      endpoint.policy.approvalMode === "ask-every"
    )
      return endpoint;
    const approvalMode: B.EndpointApprovalMode =
      bot.autonomy === "supervised"
        ? "ask-every"
        : bot.autonomy === "ask-risky"
          ? "ask-risky"
          : endpoint.policy.approvalMode;
    return { ...endpoint, policy: { ...endpoint.policy, approvalMode } };
  });
  const execute = Effect.fn("T3BotTerminal.execute")(
    function* (
      endpoint: B.Endpoint,
      request: B.EndpointExecRequest,
      run: B.EndpointCommandRun,
      approved: boolean,
    ) {
      const result = yield* runtime
        .execute(endpoint, request, {
          approved,
          onStarted: (id) => active.set(run.id, id),
          onChunk: (chunk) => PubSub.publishUnsafe(outputHub, { ...chunk, runId: run.id }),
        })
        .pipe(Effect.ensuring(Effect.sync(() => active.delete(run.id))), Effect.result);
      if (result._tag === "Failure")
        return yield* commands.save({ ...run, status: "failed", finishedAt: now() });
      const saved = { ...run, ...result.success, id: run.id };
      if (saved.status !== "pending-approval") return yield* commands.save(saved);
      const approvalItemId = SecureRandom.uuidV4Unsafe();
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const pending = yield* commands.save({ ...saved, approvalItemId });
          yield* sql`UPDATE t3bot_command_runs SET request=${yield* encode(request)} WHERE id=${run.id}`;
          yield* saveInbox({
            id: approvalItemId,
            kind: "terminal-approval",
            endpointId: run.endpointId,
            ...(run.botId ? { botId: run.botId } : {}),
            title: "Run terminal command?",
            body: saved.command,
            status: "pending",
            read: false,
            createdAt: now(),
            payload: {
              runId: run.id,
              endpointId: run.endpointId,
              botId: run.botId ?? null,
              command: saved.command,
              riskReasons: [...saved.riskReasons],
            },
          });
          return pending;
        }),
      );
    },
    (effect, _endpoint, _request, run) =>
      effect.pipe(
        Effect.onInterrupt(() =>
          sql`UPDATE t3bot_command_runs SET data=json_set(data,'$.status','cancelled','$.finishedAt',${now()}) WHERE id=${run.id} AND status='running'`.pipe(
            Effect.asVoid,
          ),
        ),
      ),
  );
  const executeCommand = Effect.fn("T3Bot.executeCommand")(function* (
    request: B.EndpointExecRequest,
  ) {
    const { endpoint, run } = yield* sql.withTransaction(
      Effect.gen(function* () {
        const endpoint = yield* load(request);
        const { connection } = endpoint;
        const secret =
          connection.transport === "remote-agent" && connection.authTokenEnvVar
            ? env[connection.authTokenEnvVar]
            : undefined;
        if (
          [request.command, request.cwd, request.reason].some(
            (text) => text && redactSecrets(text, secret ? [secret] : []) !== text,
          )
        )
          return yield* new T3BotValidationError({
            message: "Use a credential reference instead of a secret in a command.",
          });
        const risk = evaluateExecutionPolicy(endpoint, request);
        const run = yield* commands.save({
          id: B.EndpointCommandRunId.make(SecureRandom.uuidV4Unsafe()),
          endpointId: request.endpointId,
          ...(request.botId ? { botId: request.botId } : {}),
          command: request.command,
          shell: request.shell ?? "auto",
          status: "running",
          startedAt: now(),
          riskLevel: risk.riskLevel,
          riskReasons: risk.reasons,
          outputTail: "",
          truncated: false,
        });
        return { endpoint, run };
      }),
    );
    return yield* execute(endpoint, request, run, false);
  });
  const decide = Effect.fn("T3BotTerminal.decide")(function* (
    id: B.EndpointCommandRunId,
    status: "approved" | "denied" | "cancelled",
  ) {
    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* commands.get(id);
        if (current.status !== "pending-approval" || !current.approvalItemId)
          return yield* new T3BotValidationError({
            message: "Command is not waiting for approval.",
          });
        const [row] = yield* sql<{
          request: string;
        }>`SELECT request FROM t3bot_command_runs WHERE id=${id}`;
        if (!row) return yield* new T3BotValidationError({ message: "Missing command request." });
        yield* sql`UPDATE t3bot_command_runs SET request=NULL WHERE id=${id}`;
        yield* resolve(current.approvalItemId, status === "cancelled" ? "dismissed" : status);
        if (status !== "approved")
          return { run: yield* commands.save({ ...current, status, finishedAt: now() }) };
        const request = yield* decodeRequest(row.request);
        const endpoint = yield* load(request);
        const run = yield* commands.save({ ...current, status: "running" });
        return { endpoint, request, run };
      }),
    );
    if (!result.endpoint) return result.run;
    return yield* execute(result.endpoint, result.request, result.run, true);
  });
  const cancelCommandRun = Effect.fn("T3Bot.cancelCommandRun")(function* (
    id: B.EndpointCommandRunId,
  ) {
    const current = yield* commands.get(id);
    if (current.status === "pending-approval") return yield* decide(id, "cancelled");
    const runtimeId = active.get(id);
    if (!runtimeId || !(yield* runtime.cancelRun(runtimeId)))
      return yield* new T3BotValidationError({ message: "Command is not running." });
    return { ...current, status: "cancelled" as const };
  });
  return {
    executeCommand,
    cancelCommandRun,
    approveCommandRun: (id: B.EndpointCommandRunId) => decide(id, "approved"),
    denyCommandRun: (id: B.EndpointCommandRunId) => decide(id, "denied"),
    getCommandRun: commands.get,
    listCommandRuns: (filter: T3BotInputs["history"] = {}) =>
      commands.list(
        history(filter, "started_at"),
        sql`json_set(data,'$.outputTail','', '$.truncated',json(CASE WHEN length(data ->> '$.outputTail')>0 OR data ->> '$.truncated' THEN 'true' ELSE 'false' END))`,
      ),
    subscribeTerminalChunks: (id?: B.EndpointId) =>
      Stream.fromPubSub(outputHub).pipe(Stream.filter((chunk) => !id || chunk.endpointId === id)),
  };
});
