import {
  CuaAction,
  CuaMode,
  CuaPlan,
  CuaStart,
  CuaSessionId,
  type CuaConfirmDecision,
  type CuaConfirmRequest,
  type CuaPhase,
  type CuaPlanStep,
  type CuaSafetyPolicy,
  type CuaSession,
  type CuaStepEvent,
  type CuaObservation,
} from "@t3tools/t3bot-contracts/cua";
import { EndpointId } from "@t3tools/t3bot-contracts/endpoint";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { CuaError, sanitizeObservation, type DesktopBackend } from "./backend.ts";
import { classifyCuaActionRisk, isPassive, redactSecrets } from "./safety.ts";

export type CuaEvent =
  | { type: "phase"; phase: CuaPhase; sessionId: CuaSessionId }
  | { type: "step"; step: CuaStepEvent }
  | { type: "confirm"; request: CuaConfirmRequest };
export type Owner = Pick<CuaSession, "endpointId" | "botId">;
export const localOwner = { endpointId: EndpointId.make("local") };
const now = () => DateTime.formatIso(DateTime.nowUnsafe());
const validMode = Schema.is(CuaMode);
const validStart = Schema.decodeUnknownOption(CuaStart);
const validPlan = Schema.decodeUnknownOption(CuaPlan);
const validAction = Schema.decodeUnknownOption(CuaAction);
const clean = (s: string) => redactSecrets(s).slice(0, 32768);
const matches = (app: string, expected: string) => app.toLowerCase() === expected.toLowerCase();

export class CuaController {
  private session: CuaSession | undefined;
  private policy: CuaSafetyPolicy | undefined;
  private pending: { step: CuaStepEvent; action: CuaAction } | undefined;
  private queue: CuaPlanStep[] = [];
  private stopped = Deferred.makeUnsafe<void>();
  private closed = false;
  private busy = false;
  private seq = 0;
  private readonly listeners = new Set<(event: CuaEvent) => void>();
  private readonly backend: DesktopBackend;
  private readonly owner: Owner;
  constructor(backend: DesktopBackend, owner: Owner = localOwner) {
    this.backend = backend;
    this.owner = owner;
  }
  readonly events = {
    subscribe: (listener: (event: CuaEvent) => void) => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    },
  };
  private emit(event: CuaEvent) {
    for (const listener of this.listeners) listener(event);
  }
  private move(phase: CuaPhase, patch: Partial<CuaSession> = {}) {
    if (!this.session || this.session.finishedAt) return;
    const { pendingConfirmation: _, ...base } = this.session;
    const updatedAt = now();
    const terminal = phase === "completed" || phase === "stopped" || phase === "failed";
    this.session = {
      ...base,
      ...patch,
      phase,
      updatedAt,
      ...(terminal ? { finishedAt: updatedAt } : {}),
    };
    if (terminal) {
      this.queue = [];
      this.pending = undefined;
      Deferred.doneUnsafe(this.stopped, Effect.void);
    }
    if (base.phase !== phase) this.emit({ type: "phase", phase, sessionId: base.id });
  }
  private record(step: CuaStepEvent) {
    if (!this.session || this.session.id !== step.sessionId) return step;
    const steps = this.session.steps
      .filter((s) => s.stepId !== step.stepId)
      .slice(-99)
      .map((s) => {
        if (step.screenshotBase64 === undefined || s.screenshotBase64 === undefined) return s;
        const { screenshotBase64: _, screenshotMimeType: __, ...rest } = s;
        return rest;
      });
    this.session = { ...this.session, updatedAt: now(), steps: [...steps, step] };
    this.emit({ type: "step", step });
    return step;
  }
  readonly probe = Effect.fn("CuaController.probe")({ self: this }, function* () {
    const result = yield* this.backend.run({ type: "probe" }).pipe(Effect.option);
    const resolution = result._tag === "Some" ? result.value.screenResolution : undefined;
    return {
      available: !!resolution,
      backend: this.backend.kind,
      modes: resolution ? CuaMode.literals : [],
      ...(resolution ? { screenResolution: resolution } : {}),
    };
  });
  private readonly start = Effect.fn("CuaController.start")(
    { self: this },
    function* (input: CuaStart, style: CuaSession["style"]) {
      if (this.closed || this.busy || (this.session && !this.session.finishedAt))
        return yield* new CuaError({ stage: "phase" });
      const parsed = validStart(input);
      if (parsed._tag === "None" || input.mode !== input.safetyPolicy.mode)
        return yield* new CuaError({ stage: "invalid-input" });
      const { goal, mode, safetyPolicy, cuaModelSelection } = parsed.value;
      const selection = cuaModelSelection ?? safetyPolicy.cuaModelSelection;
      this.stopped = Deferred.makeUnsafe();
      this.policy = safetyPolicy;
      this.seq = 0;
      const startedAt = now();
      this.session = {
        ...this.owner,
        id: CuaSessionId.make(SecureRandom.uuidV4Unsafe()),
        goal: clean(goal),
        mode,
        style,
        phase: "starting",
        steps: [],
        privateModeApp: safetyPolicy.privateModeApp ?? null,
        ...(selection ? { cuaModelSelection: selection } : {}),
        startedAt,
        updatedAt: startedAt,
      };
      this.move("running");
      return this.session;
    },
  );
  readonly begin = Effect.fn("CuaController.begin")((input: CuaStart) =>
    this.start(input, "drive"),
  );
  private readonly dispatch = Effect.fn("CuaController.dispatch")(
    { self: this },
    function* (action: CuaAction, app?: string): Effect.fn.Return<CuaObservation, CuaError> {
      if (action.type === "wait") {
        yield* Effect.sleep(action.ms);
        return {};
      }
      if (app) {
        if (action.type === "focus_app") {
          if (!matches(action.app, app)) return yield* new CuaError({ stage: "private-mode" });
        } else {
          const current = yield* this.backend.run({ type: "foreground" });
          if (!current.activeApp || !matches(current.activeApp, app))
            return yield* new CuaError({ stage: "private-mode" });
        }
      }
      if (this.session?.phase === "paused") return yield* new CuaError({ stage: "phase" });
      if (this.session?.phase !== "running") return yield* new CuaError({ stage: "stopped" });
      const result = yield* this.backend.run(action, app);
      if (app && result.activeApp && !matches(result.activeApp, app))
        return yield* new CuaError({ stage: "private-mode" });
      return sanitizeObservation(result, app);
    },
  );
  private readonly perform = Effect.fn("CuaController.perform")(
    { self: this },
    function* (action: CuaAction, title: string, approved?: CuaStepEvent) {
      const session = this.session;
      if (this.busy || session?.phase !== "running" || !this.policy)
        return yield* new CuaError({ stage: "phase" });
      const risk = classifyCuaActionRisk(title, action);
      const preview =
        action.type === "type" ? { type: "type" as const, text: "[redacted]" } : action;
      const step: CuaStepEvent = approved ?? {
        stepId: SecureRandom.uuidV4Unsafe(),
        sessionId: session.id,
        seq: ++this.seq,
        title: clean(title),
        action: preview,
        riskFlagged: risk.risky,
        outcome: "pending",
        timestamp: now(),
      };
      const passive = isPassive(action);
      if (!approved) this.record(step);
      if (!passive && session.mode !== "act")
        return this.record({ ...step, outcome: "not_run", note: session.mode });
      if (
        !approved &&
        session.mode === "act" &&
        ((this.policy.askBeforeEveryAction && (!passive || risk.risky)) ||
          (risk.risky && this.policy.askBeforeRiskySteps))
      ) {
        const request = {
          ...this.owner,
          sessionId: session.id,
          confirmId: step.stepId,
          title: step.title,
          reason: risk.reasons.join(", ") || "Action requires approval",
          action: preview,
          createdAt: now(),
        };
        this.pending = { action, step };
        this.move("waiting-confirmation", { pendingConfirmation: request });
        this.emit({ type: "confirm", request });
        return step;
      }
      this.busy = true;
      const result = yield* Effect.raceFirst(
        this.dispatch(action, session.privateModeApp ?? undefined),
        Deferred.await(this.stopped).pipe(
          Effect.andThen(Effect.fail(new CuaError({ stage: "stopped" }))),
        ),
      ).pipe(
        Effect.result,
        Effect.ensuring(
          Effect.sync(() => {
            this.busy = false;
          }),
        ),
      );
      if (result._tag === "Failure") {
        if (result.failure.stage === "phase" && this.session?.phase === "paused") {
          if (session.style === "plan") this.queue.unshift({ action, title });
          return this.record({ ...step, outcome: "not_run", note: "Paused" });
        }
        const stopped = result.failure.stage === "stopped";
        this.record({
          ...step,
          outcome: stopped ? "stopped_by_user" : "failed",
          note: result.failure.stage,
        });
        if (!stopped) this.move("failed", { failure: result.failure.stage });
        return yield* result.failure;
      }
      return this.record({ ...step, ...result.success, outcome: "ran" });
    },
    Effect.onInterrupt(() => Effect.sync(() => this.move("stopped"))),
  );
  readonly act = Effect.fn("CuaController.act")(
    { self: this },
    function* (input: CuaAction, title: string = input.type) {
      if (this.session?.style !== "drive") return yield* new CuaError({ stage: "phase" });
      const parsed = validAction(input);
      if (parsed._tag === "None") return yield* new CuaError({ stage: "invalid-input" });
      return yield* this.perform(parsed.value, title);
    },
  );
  readonly observe = Effect.fn("CuaController.observe")(
    (options: Omit<Extract<CuaAction, { type: "observe" }>, "type"> = {}) =>
      this.act({ ...options, type: "observe" }, "Observe screen"),
  );
  private readonly advance = Effect.fn("CuaController.advance")({ self: this }, function* () {
    while (this.session?.phase === "running" && this.session.style === "plan") {
      const next = this.queue.shift();
      if (!next) {
        this.move("completed", { summary: "Plan completed" });
        break;
      }
      yield* this.perform(next.action, next.title);
    }
    return this.session;
  });
  readonly runPlan = Effect.fn("CuaController.runPlan")({ self: this }, function* (input: CuaPlan) {
    const plan = validPlan(input);
    if (plan._tag === "None") return yield* new CuaError({ stage: "invalid-input" });
    yield* this.start(plan.value, "plan");
    this.queue = [...plan.value.steps];
    return yield* this.advance();
  });
  readonly answerConfirmation = Effect.fn("CuaController.answerConfirmation")(
    { self: this },
    function* (input: CuaConfirmDecision) {
      if (
        !this.pending ||
        this.session?.phase !== "waiting-confirmation" ||
        this.pending.step.stepId !== input.confirmId ||
        typeof input.allow !== "boolean"
      )
        return yield* new CuaError({ stage: "confirmation" });
      const { step, action } = this.pending;
      this.pending = undefined;
      this.move("running");
      if (input.allow) yield* this.perform(action, step.title, step);
      else this.record({ ...step, outcome: "not_run", note: "Skipped" });
      return yield* this.advance();
    },
  );
  readonly setMode = Effect.fn("CuaController.setMode")({ self: this }, function* (mode: CuaMode) {
    if (!validMode(mode)) return yield* new CuaError({ stage: "invalid-input" });
    if (
      !this.session ||
      this.session.style !== "drive" ||
      this.busy ||
      !["running", "paused"].includes(this.session.phase)
    )
      return yield* new CuaError({ stage: "phase" });
    this.move(this.session.phase, { mode });
    return this.session;
  });
  readonly notifyUserInput = Effect.fn("CuaController.notifyUserInput")(() =>
    Effect.sync(() => {
      if (this.policy?.pauseOnUserInput && this.session?.phase === "running") this.move("paused");
      return this.session;
    }),
  );
  readonly pause = Effect.fn("CuaController.pause")({ self: this }, function* () {
    if (this.session?.phase !== "running") return yield* new CuaError({ stage: "phase" });
    this.move("paused");
    return this.session;
  });
  readonly resume = Effect.fn("CuaController.resume")({ self: this }, function* () {
    if (this.session?.phase !== "paused" || this.busy)
      return yield* new CuaError({ stage: "phase" });
    this.move("running");
    return yield* this.advance();
  });
  readonly stop = Effect.fn("CuaController.stop")(() =>
    Effect.sync(() => {
      if (this.pending) this.record({ ...this.pending.step, outcome: "stopped_by_user" });
      this.move("stopped");
      return this.session;
    }),
  );
  readonly finish = Effect.fn("CuaController.finish")(
    { self: this },
    function* ({ summary }: { summary: string }) {
      if (this.session?.phase !== "running" || this.busy || this.session.style !== "drive")
        return yield* new CuaError({ stage: "phase" });
      this.move("completed", { summary: clean(summary) });
      return this.session;
    },
  );
  readonly status = Effect.fn("CuaController.status")(() => Effect.sync(() => this.session));
  readonly close = Effect.fn("CuaController.close")(() =>
    Effect.sync(() => {
      this.closed = true;
      this.move("stopped");
      this.listeners.clear();
    }),
  );
}
export type CuaAdapter = Pick<CuaController, keyof CuaController>;
