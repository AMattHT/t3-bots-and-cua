import { it, expect } from "@effect/vitest";
import { CuaSession, type CuaAction, type CuaStart } from "@t3tools/t3bot-contracts/cua";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import {
  DemoCuaAdapter,
  CuaController,
  classifyCuaActionRisk,
  recommendCuaModels,
  parseObservation,
  redactSecrets,
  redactTree,
} from "./index.ts";
import { linuxCommand, parseLinuxResult } from "./backends/linux.ts";
import { windowsCommand } from "./backends/windows.ts";
import { macosCommand } from "./backends/macos.ts";
const start: CuaStart = {
  goal: "Draft",
  mode: "act",
  safetyPolicy: {
    mode: "act",
    askBeforeEveryAction: false,
    askBeforeRiskySteps: true,
    pauseOnUserInput: true,
    appNotes: {},
    cuaModelSelection: { providerInstanceId: "chat", model: "vision" },
  },
};
const click = { type: "click", x: 12, y: 23 } as const;
const decodeSession = Schema.decodeUnknownSync(CuaSession);

it.effect(
  "keeps the last preview across passive and pending steps and replaces it only on capture",
  () =>
    Effect.gen(function* () {
      const demo = new DemoCuaAdapter();
      yield* demo.begin({
        ...start,
        safetyPolicy: { ...start.safetyPolicy, askBeforeEveryAction: true },
      });
      const photo = yield* demo.observe({ includeAccessibility: true });
      expect(photo.screenshotBase64).toMatch(/^iVBOR/);
      expect(photo.accessibility).toContain("Mail");
      expect((yield* demo.act({ type: "list_apps" })).windows).toHaveLength(2);
      expect((yield* demo.act({ type: "wait", ms: 0 })).outcome).toBe("ran");
      const pending = yield* demo.act(click);
      expect(pending.outcome).toBe("pending");
      expect((yield* demo.status())?.steps[0]?.screenshotBase64).toBe(photo.screenshotBase64);
      const allowed = yield* demo.answerConfirmation({ confirmId: pending.stepId, allow: true });
      expect(allowed?.steps.at(-1)?.outcome).toBe("ran");
      expect(allowed?.steps[0]?.screenshotBase64).toBe(photo.screenshotBase64);
      yield* demo.observe();
      const session = decodeSession(yield* demo.status());
      expect(session.steps[0]?.screenshotBase64).toBeUndefined();
      expect(session.steps.at(-1)?.screenshotBase64).toBeTruthy();
      expect(session.cuaModelSelection).toEqual(start.safetyPolicy.cuaModelSelection);
      yield* demo.finish({ summary: "Done" });
    }),
);
it.effect(
  "executes typed plans, pauses for risky steps, skips once and continues without leaking typed text",
  () =>
    Effect.gen(function* () {
      const demo = new DemoCuaAdapter();
      const selection = {
        providerInstanceId: "codex",
        model: "gpt-6.1-terra",
        options: { fast: true },
      };
      const events: string[] = [];
      demo.events.subscribe((event) => events.push(event.type));
      const state = yield* demo.runPlan({
        ...start,
        cuaModelSelection: selection,
        steps: [
          { title: "Inspect", action: { type: "observe" } },
          { title: "Send", action: click },
          { title: "Password", action: { type: "type", text: "never-in-events" } },
          { title: "Inspect again", action: { type: "list_apps" } },
        ],
      });
      expect(state?.cuaModelSelection).toEqual(selection);
      expect(state?.phase).toBe("waiting-confirmation");
      const id = state!.pendingConfirmation!.confirmId;
      const next = yield* demo.answerConfirmation({ confirmId: id, allow: false });
      expect(next?.pendingConfirmation?.action).toEqual({ type: "type", text: "[redacted]" });
      expect(
        (yield* Effect.flip(demo.answerConfirmation({ confirmId: id, allow: true }))).stage,
      ).toBe("confirmation");
      const final = yield* demo.answerConfirmation({
        confirmId: next!.pendingConfirmation!.confirmId,
        allow: true,
      });
      expect(final?.phase).toBe("completed");
      expect(final?.steps.map((s) => s.outcome)).toEqual(["ran", "not_run", "ran", "ran"]);
      expect(events.filter((type) => type === "confirm")).toHaveLength(2);
    }),
);
it.effect("checks foreground again after approval and rejects other focus targets", () =>
  Effect.gen(function* () {
    let foreground = "Mail";
    const mutations: string[] = [];
    const client = new CuaController({
      kind: "demo",
      run: (action) =>
        Effect.sync(() => {
          if (action.type !== "foreground" && action.type !== "observe")
            mutations.push(action.type);
          return { activeApp: foreground };
        }),
    });
    const input = { ...start, safetyPolicy: { ...start.safetyPolicy, privateModeApp: "Mail" } };
    yield* client.begin(input);
    expect((yield* Effect.flip(client.act({ type: "focus_app", app: "Notes" }))).stage).toBe(
      "private-mode",
    );
    yield* client.begin(input);
    const pending = yield* client.act(click, "Send");
    expect((yield* Effect.flip(client.setMode("dry"))).stage).toBe("phase");
    foreground = "Other";
    expect(
      (yield* Effect.flip(client.answerConfirmation({ confirmId: pending.stepId, allow: true })))
        .stage,
    ).toBe("private-mode");
    expect(mutations).toEqual([]);
  }),
);
it.effect("supports dry and guide, pause and resume, and a bounded drive history", () =>
  Effect.gen(function* () {
    const demo = new DemoCuaAdapter();
    const actions: CuaAction[] = [
      click,
      { type: "focus_app", app: "Notes" },
      { type: "move", x: 9, y: 10 },
      { type: "drag", fromX: 0, fromY: 0, toX: 1, toY: 1 },
      { type: "scroll", x: 0, y: 0, deltaX: 0, deltaY: 2 },
      { type: "type", text: "abc" },
      { type: "keypress", keys: ["Control", "c"] },
    ];
    for (const mode of ["dry", "guide", "act"] as const) {
      yield* demo.begin({ ...start, mode, safetyPolicy: { ...start.safetyPolicy, mode } });
      expect((yield* demo.notifyUserInput())?.phase).toBe("paused");
      yield* demo.resume();
      yield* demo.pause();
      yield* Effect.flip(demo.act(click));
      yield* demo.resume();
      for (const action of actions)
        expect((yield* demo.act(action)).outcome).toBe(mode === "act" ? "ran" : "not_run");
      expect((yield* demo.observe()).activeApp).toBe(mode === "act" ? "Notes" : "Mail");
      if (mode === "act") {
        for (let i = 0; i < 101; i++) yield* demo.act(click);
        expect((yield* demo.status())?.steps).toHaveLength(100);
      }
      yield* demo.stop();
    }
  }),
);
it.effect("rechecks Private Mode on resume when a plan pauses during foreground inspection", () =>
  Effect.gen(function* () {
    const inspecting = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const operations: string[] = [];
    const controller = new CuaController({
      kind: "demo",
      run: (action) =>
        Effect.gen(function* () {
          operations.push(action.type);
          if (action.type === "foreground") {
            yield* Deferred.succeed(inspecting, undefined);
            yield* Deferred.await(release);
          }
          return { activeApp: "Mail" };
        }),
    });
    const plan = yield* Effect.forkChild(
      controller.runPlan({
        ...start,
        safetyPolicy: { ...start.safetyPolicy, privateModeApp: "Mail" },
        steps: [{ title: "Inspect item", action: click }],
      }),
    );
    yield* Deferred.await(inspecting);
    yield* controller.notifyUserInput();
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(plan))?.phase).toBe("paused");
    expect(operations).toEqual(["foreground"]);
    expect((yield* controller.resume())?.phase).toBe("completed");
    expect(operations).toEqual(["foreground", "foreground", "click"]);
  }),
);
it.effect("stops an in-flight wait without executing the next action", () =>
  Effect.gen(function* () {
    const demo = new DemoCuaAdapter();
    const ready = yield* Deferred.make<void>();
    demo.events.subscribe((event) => {
      if (event.type === "step") Deferred.doneUnsafe(ready, Effect.void);
    });
    const plan = yield* Effect.forkChild(
      demo.runPlan({
        ...start,
        steps: [
          { title: "Wait", action: { type: "wait", ms: 30000 } },
          { title: "Click", action: click },
        ],
      }),
    );
    yield* Deferred.await(ready);
    yield* demo.stop();
    expect((yield* Effect.flip(Fiber.join(plan))).stage).toBe("stopped");
    expect((yield* demo.status())?.steps.map((s) => s.outcome)).toEqual(["stopped_by_user"]);
  }),
);
it("classifies risky actions and redacts credential shapes", () => {
  for (const keys of [["Alt", "F4"], ["Control", "w"], ["Delete"], ["Return"]])
    expect(classifyCuaActionRisk("", { type: "keypress", keys }).risky).toBe(true);
  expect(classifyCuaActionRisk("Click Pay", click).risky).toBe(true);
  expect(classifyCuaActionRisk("", { type: "type", text: "enter password" }).risky).toBe(true);
  expect(
    redactSecrets(
      "Bearer visible sk-visible https://user:visible@host api_key=visible apikey:visible access_token=visible x-api-key: visible raw",
      ["raw"],
    ),
  ).not.toMatch(/visible|raw/);
  expect(redactTree([{ api_key: "x", nested: "Bearer y" }])).toEqual([
    { api_key: "[redacted]", nested: "Bearer [redacted]" },
  ]);
});
it("encodes text as data and rejects invalid key chords before script generation", () => {
  const action = { type: "type", text: "it's $(echo unsafe); \nend" } as const;
  expect(linuxCommand(action).command).toContain("'it'\\''s $(echo unsafe); \nend'");
  for (const build of [windowsCommand, macosCommand])
    expect(build(action).command).not.toContain("unsafe");
  for (const build of [linuxCommand, windowsCommand, macosCommand])
    expect(() => build({ type: "keypress", keys: ["Ctrl", "x;bad"] })).toThrow();
  expect(windowsCommand({ type: "observe" }).command).toContain("UIAutomationClient");
  expect(macosCommand({ type: "observe" }).command).toContain("screencapture");
  const list = Buffer.from("0x00000033 0 mail.Mail host Inbox\n").toString("base64");
  expect(parseLinuxResult("900 700\nTWFpbA==\nSW5ib3g=\n" + list)).toMatchObject({
    activeApp: "Mail",
    activeWindow: "Inbox",
    windows: [{ app: "Mail", title: "Inbox" }],
  });
  expect(
    parseObservation({
      activeApp: "Mail",
      screenshotBase64: "iVBORw0KGgo" + "a".repeat(2 * 1024 * 1024),
      screenshotMimeType: "image/png",
    }),
  ).toEqual({ activeApp: "Mail" });
});
const provider = (driverKind: string, ...models: string[]) => ({
  providerInstanceId: driverKind + "-personal",
  driverKind,
  displayName: driverKind,
  enabled: true,
  models: models.map((id) => ({ id })),
});
it("prioritizes enabled Antigravity and Codex CUA picks and suggests only missing families", () => {
  const ag = provider("antigravity", "gemini-4-neon", "gemini-4-hydrogen-preview");
  const codex = provider("codex", "gpt-6.3-astra", "gpt-6.1-terra");
  const ranking = recommendCuaModels([codex, ag]);
  expect(ranking.recommended).toMatchObject({
    providerInstanceId: "antigravity-personal",
    model: "gemini-4-hydrogen-preview",
    recommended: true,
  });
  expect(ranking.suggestedToConnect.map((m) => m.model)).toEqual(["gemini-live"]);
  expect(recommendCuaModels([codex]).recommended?.model).toBe("gpt-6.1-terra");
  expect(
    recommendCuaModels([codex, provider("antigravity", "gemini-4-live-fast")]).recommended?.model,
  ).toBe("gemini-4-live-fast");
});
it("keeps Claude-only and local recommendations on the user's own models", () => {
  const claude = provider("claude", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5");
  expect(recommendCuaModels([claude]).recommended?.model).toBe("claude-sonnet-5-5");
  expect(
    recommendCuaModels([provider("ollama", "generic", "qwen3-vl:8b")]).recommended,
  ).toMatchObject({ tier: "local", model: "qwen3-vl:8b" });
});
it("does not recommend disabled or unauthenticated subscriptions", () => {
  const result = recommendCuaModels([
    { ...provider("codex", "gpt-6.1-terra"), enabled: false },
    { ...provider("antigravity", "gemini-live"), authenticated: false },
  ]);
  expect(result.recommended).toBeNull();
  expect(result.available).toHaveLength(0);
  expect(result.suggestedToConnect).toHaveLength(3);
  expect(result.suggestedToConnect.every((m) => !m.available && !m.recommended)).toBe(true);
});
