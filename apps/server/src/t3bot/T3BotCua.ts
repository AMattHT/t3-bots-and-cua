import type { T3BotInputs } from "@t3tools/contracts";
import * as EndpointRuntime from "@t3tools/endpoint-runtime/EndpointRuntime";
import type { CuaAdapter, CuaEvent } from "@t3tools/t3-cua/controller";
import { DemoCuaAdapter } from "@t3tools/t3-cua/demoAdapter";
import { recommendCuaModels } from "@t3tools/t3-cua/modelRecommendations";
import type * as B from "@t3tools/t3bot-contracts/index";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as T3BotStore from "./T3BotStore.ts";
import { balanced } from "./T3BotDatabase.ts";
import { T3BotValidationError } from "./errors.ts";

interface Active {
  readonly adapter: CuaAdapter;
  readonly scope: Scope.Closeable;
  readonly botId: B.T3BotId | undefined;
  readonly mayAct: boolean;
}
function eventId(event: CuaEvent) {
  return event.type === "phase"
    ? event.sessionId
    : event.type === "step"
      ? event.step.sessionId
      : event.request.sessionId;
}
function liveStep({ accessibility: _, windows: __, ...step }: B.CuaStepEvent) {
  return step;
}
function historyStep({ screenshotBase64: _, screenshotMimeType: __, ...step }: B.CuaStepEvent) {
  return liveStep(step);
}

export const make = Effect.gen(function* () {
  const runtime = yield* EndpointRuntime.EndpointRuntime;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const { sql, sessions, endpoints, assignedBot, saveInbox, resolve, history } =
    yield* T3BotStore.T3BotStore;
  const parent = yield* Effect.scope;
  const events = yield* PubSub.sliding<CuaEvent>(16);
  yield* Effect.addFinalizer(() => PubSub.shutdown(events));
  const active = new Map<B.CuaSessionId, Active>();
  const occupied = new Set<B.EndpointId>();
  const listCuaModelRecommendations = Effect.fn("T3Bot.listCuaModelRecommendations")(function* () {
    return recommendCuaModels(
      (yield* providers.getProviders).map((p) => ({
        providerInstanceId: p.instanceId,
        driverKind: p.driver,
        displayName: p.displayName ?? p.driver,
        enabled: p.enabled && p.installed && p.status !== "disabled" && p.status !== "error",
        authenticated: p.auth.status !== "unauthenticated",
        models: p.models.map((model) => ({ id: model.slug, label: model.name })),
      })),
    );
  });
  const open = Effect.fn("T3BotCua.open")(function* (endpoint: B.Endpoint, demo = false) {
    if (demo) {
      const adapter = new DemoCuaAdapter({ endpointId: endpoint.id });
      yield* Effect.addFinalizer(() => adapter.close());
      return adapter;
    }
    return yield* runtime.openCuaAdapter(
      endpoint.capabilities.cua ? endpoint : { ...endpoint, ...(yield* runtime.probe(endpoint)) },
    );
  });
  const probeCua = Effect.fn("T3Bot.probeCua")(function* (id: B.EndpointId, demo = false) {
    const endpoint = yield* endpoints.get(id);
    if (!demo && !endpoint.capabilities.cua) {
      const { capabilities: c } = yield* runtime.probe(endpoint);
      if (c.cuaBackend)
        return {
          available: c.cuaAvailable,
          backend: c.cuaBackend,
          modes: c.cuaModes,
          ...(c.screenResolution ? { screenResolution: c.screenResolution } : {}),
        };
    }
    return yield* (yield* open(endpoint, demo)).probe();
  }, Effect.scoped);
  const snapshot = Effect.fn("T3BotCua.snapshot")(function* ({ adapter, botId }: Active) {
    const current = yield* adapter.status();
    if (!current) return yield* new T3BotValidationError({ message: "No active desktop session." });
    const owner = botId ? { botId } : {};
    const pending = current.pendingConfirmation;
    return {
      ...current,
      ...owner,
      ...(pending ? { pendingConfirmation: { ...pending, ...owner } } : {}),
    };
  });
  const persist = Effect.fn("T3BotCua.persist")(function* (
    entry: Active,
    previous?: B.CuaConfirmRequest,
    decision?: B.CuaConfirmDecision,
  ) {
    const live = yield* snapshot(entry);
    const current = { ...live, steps: live.steps.map(historyStep) };
    const pending = current.pendingConfirmation;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sessions.save(current);
        if (previous && previous.confirmId !== pending?.confirmId) {
          yield* resolve(
            previous.confirmId,
            decision ? (decision.allow ? "approved" : "denied") : "dismissed",
          );
        }
        if (pending && pending.confirmId !== previous?.confirmId) {
          yield* saveInbox({
            id: pending.confirmId,
            kind: "cua-confirmation",
            ...(current.botId ? { botId: current.botId } : {}),
            endpointId: current.endpointId,
            title: "Allow desktop action?",
            body: pending.title + "\n" + pending.reason,
            payload: {
              sessionId: current.id,
              confirmId: pending.confirmId,
              action: pending.action ?? null,
            },
            status: "pending",
            read: false,
            createdAt: pending.createdAt,
          });
          yield* sql.afterCommit(
            PubSub.publish(events, { type: "confirm", request: pending }).pipe(Effect.asVoid),
          );
        }
      }),
    );
    if (current.finishedAt) yield* Scope.close(entry.scope, Exit.void);
    return current;
  });
  const start = Effect.fn("T3BotCua.start")(function* (
    input: T3BotInputs["begin"] | T3BotInputs["plan"],
  ) {
    const { endpointId, botId } = input;
    const bot = yield* assignedBot(endpointId, botId, "cua");
    const endpoint = yield* endpoints.get(endpointId);
    const policy = bot?.cuaSafetyPolicy ?? input.safetyPolicy ?? balanced;
    const mode = input.mode ?? input.safetyPolicy?.mode ?? policy.mode;
    const mayAct =
      policy.mode === "act" &&
      (input.safetyPolicy?.mode ?? "act") === "act" &&
      endpoint.policy.approvalMode !== "read-only";
    if (mode === "act" && !mayAct)
      return yield* new T3BotValidationError({
        message: "This endpoint or bot only allows previews.",
      });
    const safetyPolicy = {
      ...policy,
      mode,
      privateModeApp: policy.privateModeApp ?? input.safetyPolicy?.privateModeApp ?? null,
      askBeforeRiskySteps:
        policy.askBeforeRiskySteps ||
        !!input.safetyPolicy?.askBeforeRiskySteps ||
        bot?.autonomy === "ask-risky" ||
        endpoint.policy.approvalMode === "ask-risky",
      askBeforeEveryAction:
        policy.askBeforeEveryAction ||
        !!input.safetyPolicy?.askBeforeEveryAction ||
        bot?.autonomy === "supervised" ||
        endpoint.policy.approvalMode === "ask-every",
    };
    if (occupied.has(endpointId))
      return yield* new T3BotValidationError({
        message: "This endpoint already has an active desktop session.",
      });
    occupied.add(endpointId);
    const scope = Scope.forkUnsafe(parent);
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => occupied.delete(endpointId)),
    );
    const launch = Effect.gen(function* () {
      const adapter = yield* open(endpoint, input.demo).pipe(Scope.provide(scope));
      const entry = { scope, adapter, botId, mayAct };
      let sessionId: B.CuaSessionId | undefined;
      const unsubscribe = adapter.events.subscribe((event) => {
        if (!sessionId) {
          sessionId = eventId(event);
          active.set(sessionId, entry);
        }
        // A confirmation must already be answerable through the Inbox when subscribers see it.
        if (event.type !== "confirm")
          PubSub.publishUnsafe(
            events,
            event.type === "step" ? { ...event, step: liveStep(event.step) } : event,
          );
      });
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          unsubscribe();
          if (sessionId) active.delete(sessionId);
        }),
      );
      const result = yield* (
        "steps" in input
          ? adapter.runPlan({ ...input, mode, safetyPolicy })
          : adapter.begin({ ...input, mode, safetyPolicy })
      ).pipe(Effect.result);
      if (!sessionId && result._tag === "Failure") return yield* result.failure;
      const session = yield* persist(entry);
      if (result._tag === "Failure") return yield* result.failure;
      return session;
    });
    return yield* launch.pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
  });
  const find = Effect.fn("T3BotCua.find")(function* (id: B.CuaSessionId) {
    const entry = active.get(id);
    if (!entry)
      return yield* new T3BotValidationError({
        message: "This desktop session is no longer active.",
      });
    return entry;
  });
  const change = Effect.fn("T3BotCua.change")(function* <A, E>(
    id: B.CuaSessionId,
    operation: (c: CuaAdapter) => Effect.Effect<A, E>,
    decision?: B.CuaConfirmDecision,
  ) {
    const entry = yield* find(id);
    const previous = (yield* entry.adapter.status())?.pendingConfirmation;
    const result = yield* operation(entry.adapter).pipe(
      Effect.result,
      Effect.onInterrupt(() =>
        entry.adapter
          .stop()
          .pipe(
            Effect.andThen(persist(entry, previous, decision)),
            Effect.ensuring(Scope.close(entry.scope, Exit.void)),
            Effect.asVoid,
          ),
      ),
    );
    const session = yield* persist(entry, previous, decision).pipe(Effect.uninterruptible);
    if (result._tag === "Failure") return yield* Effect.fail(result.failure);
    return { session, value: result.success };
  });
  const sessionOf = <A extends { session: B.CuaSession }>(row: A) => row.session;
  return {
    listCuaModelRecommendations,
    probeCua,
    beginCua: (input: T3BotInputs["begin"]) => start(input),
    runCuaPlan: (input: T3BotInputs["plan"]) => start(input),
    observeCua: (id: B.CuaSessionId, options?: Parameters<CuaAdapter["observe"]>[0]) =>
      change(id, (c) => c.observe(options)).pipe(Effect.map((r) => r.value)),
    actCua: (id: B.CuaSessionId, action: B.CuaAction, title?: string) =>
      change(id, (c) => c.act(action, title)).pipe(Effect.map((r) => r.value)),
    pauseCua: (id: B.CuaSessionId) => change(id, (c) => c.pause()).pipe(Effect.map(sessionOf)),
    resumeCua: (id: B.CuaSessionId) => change(id, (c) => c.resume()).pipe(Effect.map(sessionOf)),
    setCuaMode: Effect.fn("T3Bot.setCuaMode")(function* (id: B.CuaSessionId, mode: B.CuaMode) {
      if (mode === "act" && !(yield* find(id)).mayAct)
        return yield* new T3BotValidationError({
          message: "This endpoint or bot only allows previews.",
        });
      return yield* change(id, (c) => c.setMode(mode)).pipe(Effect.map(sessionOf));
    }),
    stopCua: (id: B.CuaSessionId) => change(id, (c) => c.stop()).pipe(Effect.map(sessionOf)),
    finishCua: (id: B.CuaSessionId, summary: string) =>
      change(id, (c) => c.finish({ summary })).pipe(Effect.map(sessionOf)),
    answerCuaConfirmation: (id: B.CuaSessionId, decision: B.CuaConfirmDecision) =>
      change(id, (c) => c.answerConfirmation(decision), decision).pipe(Effect.map(sessionOf)),
    getCuaSession: Effect.fn("T3Bot.getCuaSession")(function* (id: B.CuaSessionId) {
      const entry = active.get(id);
      if (!entry) return yield* sessions.get(id);
      const current = yield* snapshot(entry);
      return { ...current, steps: current.steps.map(liveStep) };
    }),
    listCuaSessions: (filter: T3BotInputs["history"] = {}) =>
      sessions.list(history(filter, "updated_at"), sql`json_set(data,'$.steps',json('[]'))`),
    subscribeCuaEvents: (id?: B.CuaSessionId) =>
      Stream.fromPubSub(events).pipe(Stream.filter((event) => !id || eventId(event) === id)),
    isOccupied: (id: B.EndpointId) => occupied.has(id),
  };
});
