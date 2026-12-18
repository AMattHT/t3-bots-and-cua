import {
  CommandId,
  MessageId,
  ThreadId,
  ProjectId,
  RunId,
  type T3BotInputs,
} from "@t3tools/contracts";
import * as B from "@t3tools/t3bot-contracts/index";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as T3BotStore from "./T3BotStore.ts";
import * as T3BotCatalog from "./T3BotCatalog.ts";
import * as T3BotCua from "./T3BotCua.ts";
import * as T3BotTerminal from "./T3BotTerminal.ts";
import { now, encode } from "./T3BotDatabase.ts";
import { computeNextRoutineRunAt } from "./routineSchedule.ts";
import { T3BotValidationError } from "./errors.ts";

const terminalPayload = Schema.decodeUnknownEffect(
  Schema.Struct({ runId: B.EndpointCommandRunId }),
);
const cuaPayload = Schema.decodeUnknownEffect(
  Schema.Struct({ sessionId: B.CuaSessionId, confirmId: Schema.String }),
);
const decodeThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ threadId: ThreadId, projectId: ProjectId, runId: RunId })),
);
const uuid = SecureRandom.uuidV4Unsafe;

const make = Effect.gen(function* () {
  const { sql, routines, routineRuns, inbox, saveInbox, subscribeInbox } =
    yield* T3BotStore.T3BotStore;
  const catalog = yield* T3BotCatalog.make;
  const terminal = yield* T3BotTerminal.make;
  const { isOccupied, ...cua } = yield* T3BotCua.make;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scope = yield* Effect.scope;
  const target = Effect.fn("T3Bot.target")(function* (bot: B.T3Bot) {
    if (!bot.threadId)
      return yield* new T3BotValidationError({ message: "Assign a thread to the bot first." });
    const threadId = ThreadId.make(bot.threadId);
    const shell = yield* threads.getThreadShell(threadId);
    if (!shell || shell.archivedAt || shell.deletedAt)
      return yield* new T3BotValidationError({ message: "Bot thread is unavailable." });
    return { projectId: shell.projectId, threadId };
  });
  const dispatch = Effect.fn("T3Bot.dispatch")(function* (bot: B.T3Bot, instruction: string) {
    if (!bot.enabled) return yield* new T3BotValidationError({ message: "Bot is disabled." });
    const thread = yield* target(bot);
    const context = yield* catalog.buildBotPromptContext(bot.id);
    const { run } = yield* threads.sendToThread({
      ...thread,
      commandId: CommandId.make(uuid()),
      messageId: MessageId.make(uuid()),
      text: context + "\n\n" + instruction,
      attachments: [],
      mode: "queue",
      createdBy: "user",
      creationSource: "server",
    });
    return { ...thread, runId: run.id };
  });
  const runBot = Effect.fn("T3Bot.runBot")(function* (id: B.T3BotId, instruction: string) {
    return (yield* dispatch(yield* catalog.getBot(id), instruction)).runId;
  });
  const stopBot = Effect.fn("T3Bot.stopBot")(function* (id: B.T3BotId, runId: RunId) {
    const thread = yield* target(yield* catalog.getBot(id));
    yield* threads.interruptThread({ ...thread, runId, commandId: CommandId.make(uuid()) });
  });
  const runSkill = Effect.fn("T3Bot.runSkill")(function* (id: string, botId: B.T3BotId) {
    const skill = yield* catalog.getSkill(id);
    const bot = yield* catalog.getBot(botId);
    if (
      !bot.capabilities.skills ||
      skill.status !== "ready" ||
      (skill.botId && skill.botId !== botId)
    )
      return yield* new T3BotValidationError({ message: "This skill is unavailable to the bot." });
    return yield* runBot(
      botId,
      [skill.name, ...skill.steps, skill.verification].filter(Boolean).join("\n"),
    );
  });
  const listRoutineRuns = (id: string) =>
    routineRuns.list(sql`WHERE routine_id=${id} ORDER BY started_at DESC,rowid DESC LIMIT 100`);
  const activeRoutine = (run: B.BotRoutineRun) =>
    run.status === "queued" || run.status === "running";
  const running = new Map<string, Effect.Success<ReturnType<typeof dispatch>>>();
  const settle = Effect.fn("T3Bot.settle")(function* (
    id: string,
    status: "failed" | "cancelled" | "completed",
  ) {
    const run = yield* routineRuns.get(id);
    if (!activeRoutine(run)) return run;
    const routine = yield* routines.get(run.routineId);
    yield* routines.save({ ...routine, lastStatus: status, updatedAt: now() });
    return yield* routineRuns.save({ ...run, status, finishedAt: now() });
  }, sql.withTransaction);
  const follow = Effect.fn("T3Bot.follow")(
    function* (id: string, thread: Effect.Success<ReturnType<typeof dispatch>>) {
      while (running.has(id)) {
        const { run } = yield* threads.waitForThread({ ...thread, timeoutMs: 60000 });
        if (!run) return yield* settle(id, "failed");
        if (ThreadManagementService.isTerminalRunStatus(run.status))
          return yield* settle(
            id,
            run.status === "completed"
              ? "completed"
              : run.status === "failed"
                ? "failed"
                : "cancelled",
          );
      }
    },
    (effect, id) =>
      effect.pipe(
        Effect.catch(() => settle(id, "failed")),
        Effect.ensuring(Effect.sync(() => running.delete(id))),
      ),
  );
  const track = Effect.fn("T3Bot.track")(function* (
    id: string,
    thread: Effect.Success<ReturnType<typeof dispatch>>,
  ) {
    running.set(id, thread);
    yield* follow(id, thread).pipe(Effect.forkIn(scope));
  });
  // Reattach to existing runs without resending an instruction after a restart.
  const outstanding = yield* sql<{
    id: string;
    thread: string | null;
  }>`SELECT id,thread FROM t3bot_routine_runs WHERE status IN ('queued','running') AND status='running'`;
  for (const row of outstanding) {
    if (row.thread === null) yield* settle(row.id, "failed");
    else yield* track(row.id, yield* decodeThread(row.thread));
  }
  const runRoutineNow = Effect.fn("T3Bot.runRoutineNow")(function* (id: string) {
    const { run, routine, bot } = yield* sql.withTransaction(
      Effect.gen(function* () {
        const routine = yield* routines.get(id);
        const bot = yield* catalog.getBot(routine.botId);
        if (!bot.enabled || !bot.capabilities.routines)
          return yield* new T3BotValidationError({ message: "Bot routines are disabled." });
        const [latest] = yield* routineRuns.list(
          sql`WHERE routine_id=${id} AND status IN ('queued','running') LIMIT 1`,
        );
        if (latest)
          return yield* new T3BotValidationError({
            message: "This routine already has an active run.",
          });
        const run = yield* routineRuns.save({
          id: uuid(),
          routineId: id,
          botId: bot.id,
          status: bot.threadId ? "running" : "queued",
          startedAt: now(),
        });
        yield* routines.save({
          ...routine,
          lastRunAt: run.startedAt,
          lastStatus: run.status,
          updatedAt: now(),
        });
        return { run, routine, bot };
      }),
    );
    if (bot.threadId) {
      yield* Effect.gen(function* () {
        const thread = yield* dispatch(bot, routine.instruction);
        yield* sql`UPDATE t3bot_routine_runs SET thread=${yield* encode(thread)} WHERE id=${run.id}`;
        yield* track(run.id, thread);
      }).pipe(
        Effect.tapError(() => settle(run.id, "failed")),
        Effect.uninterruptible,
      );
    }
    return run;
  });
  const cancelRoutineRun = Effect.fn("T3Bot.cancelRoutineRun")(function* (id: string) {
    const run = yield* routineRuns.get(id);
    const thread = running.get(id);
    if (run.status === "running" && !thread)
      return yield* new T3BotValidationError({ message: "The routine is still starting." });
    if (thread) {
      yield* threads.interruptThread({ ...thread, commandId: CommandId.make(uuid()) });
      running.delete(id);
    }
    return yield* settle(id, "cancelled");
  });
  const tickScheduledRoutines = Effect.fn("T3Bot.tickScheduledRoutines")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const all = yield* routines.list();
    for (const routine of all) {
      if (!routine.enabled || routine.scheduleKind === "manual") continue;
      const dueMs = routine.nextRunAt ? Date.parse(routine.nextRunAt) : Number.NaN;
      if (!Number.isFinite(dueMs)) {
        const computed = computeNextRoutineRunAt(routine, nowMs);
        if (computed) {
          yield* routines.save({ ...routine, nextRunAt: computed, updatedAt: now() });
        }
        continue;
      }
      if (dueMs > nowMs) continue;
      const nextRunAt =
        routine.scheduleKind === "once" ? undefined : computeNextRoutineRunAt(routine, nowMs);
      const { nextRunAt: _, ...withoutNext } = routine;
      yield* routines.save({
        ...withoutNext,
        ...(routine.scheduleKind === "once" ? { enabled: false } : {}),
        ...(nextRunAt ? { nextRunAt } : {}),
        updatedAt: now(),
      });
      yield* runRoutineNow(routine.id).pipe(Effect.ignore);
    }
  });
  yield* Effect.forever(
    Effect.sleep(Duration.seconds(30)).pipe(
      Effect.andThen(tickScheduledRoutines().pipe(Effect.ignore)),
    ),
  ).pipe(Effect.forkIn(scope));
  const listInbox = ({ status, unreadOnly, limit }: T3BotInputs["inboxList"] = {}) =>
    inbox.list(
      sql`WHERE ${sql.and([...(status ? [sql`status=${status}`] : []), ...(unreadOnly ? [sql`data ->> '$.read'=0`] : [])])} ORDER BY (status='pending') DESC,created_at DESC,rowid DESC LIMIT ${Math.min(100, Math.max(1, limit ?? 50))}`,
    );
  const markInboxRead = Effect.fn("T3Bot.markInboxRead")(function* (id: string, read: boolean) {
    return yield* saveInbox({ ...(yield* inbox.get(id)), read });
  }, sql.withTransaction);
  const answer = Effect.fn("T3Bot.answerInboxItem")(function* (id: string, allow: boolean) {
    const item = yield* inbox.get(id);
    if (item.status !== "pending")
      return yield* new T3BotValidationError({ message: "This item has already been answered." });
    if (item.kind === "terminal-approval") {
      const { runId } = yield* terminalPayload(item.payload);
      yield* allow ? terminal.approveCommandRun(runId) : terminal.denyCommandRun(runId);
    } else if (item.kind === "cua-confirmation") {
      const { sessionId, confirmId } = yield* cuaPayload(item.payload);
      yield* cua.answerCuaConfirmation(sessionId, { confirmId, allow });
    } else
      return yield* new T3BotValidationError({ message: "This item does not require approval." });
    return yield* inbox.get(id);
  });
  const close = Effect.fn("T3Bot.closeInboxItem")(function* (
    id: string,
    status: "resolved" | "dismissed",
  ) {
    const item = yield* inbox.get(id);
    if (
      item.status === "pending" &&
      (item.kind === "terminal-approval" || item.kind === "cua-confirmation")
    )
      return yield* new T3BotValidationError({ message: "Approve or deny this request first." });
    return yield* saveInbox({ ...item, status, read: true, resolvedAt: now() });
  }, sql.withTransaction);
  const idle = (id: B.EndpointId) =>
    isOccupied(id)
      ? Effect.fail(new T3BotValidationError({ message: "Stop the desktop session first." }))
      : Effect.void;
  return {
    ...catalog,
    ...terminal,
    ...cua,
    runBot,
    stopBot,
    runSkill,
    updateEndpoint: (input: B.EndpointUpdateInput) =>
      idle(input.id).pipe(Effect.andThen(catalog.updateEndpoint(input))),
    deleteEndpoint: (id: B.EndpointId) => idle(id).pipe(Effect.andThen(catalog.deleteEndpoint(id))),
    runRoutineNow,
    cancelRoutineRun,
    listRoutineRuns,
    listInbox,
    getInboxItem: inbox.get,
    markInboxRead,
    subscribeInbox,
    approveInboxItem: (id: string) => answer(id, true),
    denyInboxItem: (id: string) => answer(id, false),
    resolveInboxItem: (id: string) => close(id, "resolved"),
    dismissInboxItem: (id: string) => close(id, "dismissed"),
  };
});
export class T3BotService extends Context.Service<T3BotService, Effect.Success<typeof make>>()(
  "t3/t3bot/T3BotService",
) {}
export const layer = Layer.effect(T3BotService, make).pipe(Layer.provide(T3BotStore.layer));
