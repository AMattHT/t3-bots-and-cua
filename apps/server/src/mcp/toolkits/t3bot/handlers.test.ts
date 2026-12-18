import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import { McpSchema } from "effect/ai";
import { T3BotId } from "@t3tools/t3bot-contracts/bot";
import { T3BotService } from "../../../t3bot/T3BotService.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as Schema from "effect/Schema";
import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as T3Bot from "../../../t3bot/layer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as Handlers from "./handlers.ts";
import { makeToolkit } from "./tools.ts";

const T3BotToolkit = makeToolkit(() => false);
const live = McpToolAccess.HandlersLayer.layer(Handlers.makeLayer(T3BotToolkit)).pipe(
  Layer.provideMerge(T3Bot.layer),
  Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "t3bot-mcp" })),
);
const calls = [
  [
    "t3bot_endpoint",
    { action: "list" },
    { action: "exec", endpointId: "local", command: "echo shutdown" },
  ],
  [
    "t3bot_cua",
    { action: "models" },
    { action: "begin", demo: true, goal: "Inspect", botId: "assistant" },
  ],
  ["t3bot_memory", { action: "list" }, { action: "save", key: "language", content: "French" }],
  [
    "t3bot_assistant",
    { action: "list_bots" },
    { action: "save_skill_draft", name: "Report", steps: ["Check status"] },
  ],
] as const;

const call = Effect.fn("T3BotTest.call")(function* (
  access: McpInvocationContext.McpClientCaller["access"],
  name: keyof typeof T3BotToolkit.tools,
  input: Record<string, Schema.Json>,
) {
  const toolkit = yield* T3BotToolkit;
  const parts = yield* toolkit.handle(name, input).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment:test"),
      capabilities: new Set(["orchestration" as const]),
      thread: undefined,
      client: { access, sessionId: "client", label: "test" },
      issuedAt: 0,
      requestNamespace: "test",
    }),
  );
  return parts.at(-1)?.result;
});
it.effect(
  "dispatches four tools and enforces each action's grant before it reaches the service",
  () =>
    Effect.gen(function* () {
      for (const [name, read, write] of calls) {
        expect(yield* call("read-only", name, read)).toHaveProperty("result");
        for (const access of ["read-only", "approval-required"] as const)
          expect(yield* call(access, name, write)).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* call("full-access", "t3bot_endpoint", calls[0][2])).toMatchObject({
        result: { status: "pending-approval" },
      });
      expect(yield* call("full-access", "t3bot_cua", calls[1][2])).toMatchObject({
        result: { phase: "running" },
      });
      expect(yield* call("full-access", "t3bot_memory", calls[2][2])).toMatchObject({
        result: { scope: "shared" },
      });
      expect(
        yield* call("full-access", "t3bot_memory", {
          action: "save",
          key: "bad",
          content: "sk-secret1234567890",
        }),
      ).toMatchObject({ code: "invalid_request" });
      expect(yield* call("full-access", "t3bot_assistant", calls[3][2])).toMatchObject({
        result: { status: "draft" },
      });
      expect(yield* call("read-only", "t3bot_assistant", { action: "inbox" })).toMatchObject({
        result: [{ kind: "terminal-approval" }],
      });
    }).pipe(Effect.provide(live)),
);

it.effect("only enabled bot threads discover and invoke bot tools, with assignment enforced", () =>
  Effect.gen(function* () {
    const s = yield* T3BotService;
    const [toolkit, handlersLayer] = yield* Handlers.registration;
    const threadId = ThreadId.make("thread:bot");
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:test"),
      capabilities: new Set(["orchestration"]),
      thread: {
        threadId,
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      issuedAt: 0,
      requestNamespace: "test",
    };
    const check = Effect.fn("T3BotTest.check")(function* (enabled: boolean) {
      const handlers = yield* toolkit;
      for (const [name, input] of calls) {
        const predicate = Context.getOrUndefined(
          toolkit.tools[name].annotations,
          McpSchema.EnabledWhen,
        );
        expect(
          predicate?.({
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          }),
        ).toBe(enabled);
        const parts = yield* handlers.handle(name, input).pipe(Stream.unwrap, Stream.runCollect);
        expect(parts.at(-1)?.result).toHaveProperty(enabled ? "result" : "code");
      }
    });
    yield* Effect.gen(function* () {
      const id = T3BotId.make("assistant");
      yield* check(false);
      const bot = yield* s.updateBot({ id, threadId });
      yield* check(true);
      const handlers = yield* toolkit;
      const exec = (endpointId: string) =>
        handlers
          .handle("t3bot_endpoint", { action: "exec", endpointId, command: "echo shutdown" })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((parts) => parts.at(-1)?.result),
          );
      expect(yield* exec("local")).toMatchObject({
        result: { status: "pending-approval", botId: id },
      });
      expect(yield* exec("other")).toHaveProperty("code");
      const other = yield* s.createBot({ ...bot, name: "Other" });
      yield* s.updateBot({ id, enabled: false });
      yield* check(true);
      yield* s.updateBot({ id: other.id, threadId: "thread:other" });
      yield* check(false);
      expect(s.isBotThread("thread:other")).toBe(true);
      yield* s.deleteBot(other.id);
      expect(s.isBotThread("thread:other")).toBe(false);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provide(
        Layer.merge(McpToolAccess.HandlersLayer.layer(handlersLayer), liveThreadsLayer),
      ),
    );
  }).pipe(Effect.provide(live)),
);
