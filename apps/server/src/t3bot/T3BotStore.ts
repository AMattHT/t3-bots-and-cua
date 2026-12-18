import * as B from "@t3tools/t3bot-contracts/index";
import type { T3BotInputs } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Fragment } from "effect/sql/Statement";
import * as T3BotDatabase from "./T3BotDatabase.ts";
import { T3BotNotFoundError, T3BotValidationError } from "./errors.ts";

const make = Effect.gen(function* () {
  const sql = yield* T3BotDatabase.T3BotDatabase;
  const inboxHub = yield* PubSub.sliding<B.BotInboxItem>(64);
  yield* Effect.addFinalizer(() => PubSub.shutdown(inboxHub));

  function table<A extends { readonly id: string }>(name: string, schema: Schema.Decoder<A>) {
    const identifier = sql("t3bot_" + name);
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
    const list = Effect.fn("T3BotStore.list")(function* (
      suffix: Fragment = sql``,
      projection: Fragment = sql`data`,
    ) {
      const rows = yield* sql<{
        data: string;
      }>`SELECT ${projection} AS data FROM ${identifier} ${suffix}`;
      return yield* Effect.forEach(rows, (row) => decode(row.data));
    });
    const get = Effect.fn("T3BotStore.get")(function* (id: string) {
      const [value] = yield* list(sql`WHERE id=${id}`);
      if (!value) return yield* new T3BotNotFoundError({ resource: name });
      return value;
    });
    const save = Effect.fn("T3BotStore.save")(function* (value: A) {
      yield* sql`INSERT INTO ${identifier}(id,data) VALUES(${value.id},${yield* T3BotDatabase.encode(value)}) ON CONFLICT(id) DO UPDATE SET data=excluded.data`;
      return value;
    });
    const remove = Effect.fn("T3BotStore.remove")(function* (id: string) {
      const deleted = yield* sql`DELETE FROM ${identifier} WHERE id=${id} RETURNING id`;
      if (!deleted.length) return yield* new T3BotNotFoundError({ resource: name });
    });
    return { list, get, save, remove };
  }
  const bots = table("bots", B.T3Bot);
  const endpoints = table("endpoints", B.Endpoint);
  const commands = table("command_runs", B.EndpointCommandRun);
  const sessions = table("cua_sessions", B.CuaSession);
  const memories = table("memories", B.BotMemoryItem);
  const skills = table("skills", B.BotSkill);
  const routines = table("routines", B.BotRoutine);
  const routineRuns = table("routine_runs", B.BotRoutineRun);
  const inbox = table("inbox", B.BotInboxItem);
  const saveInbox = Effect.fn("T3BotStore.saveInbox")(function* (item: B.BotInboxItem) {
    yield* inbox.save(item);
    yield* sql.afterCommit(PubSub.publish(inboxHub, item).pipe(Effect.asVoid));
    return item;
  });
  const resolve = Effect.fn("T3BotStore.resolve")(function* (
    id: string,
    status: Exclude<B.BotInboxItem["status"], "pending">,
  ) {
    const item = yield* inbox.get(id);
    if (item.status !== "pending")
      return yield* new T3BotValidationError({ message: "This item has already been answered." });
    return yield* saveInbox({ ...item, status, read: true, resolvedAt: T3BotDatabase.now() });
  });
  const history = (
    { endpointId, botId, limit }: T3BotInputs["history"],
    order: "updated_at" | "started_at",
  ) => {
    const filters = [
      ...(endpointId ? [sql`endpoint_id=${endpointId}`] : []),
      ...(botId ? [sql`bot_id=${botId}`] : []),
    ];
    return sql`WHERE ${sql.and(filters)} ORDER BY ${sql(order)} DESC,rowid DESC LIMIT ${Math.min(100, Math.max(1, limit ?? 25))}`;
  };
  const assignedBot = Effect.fn("T3BotStore.assignedBot")(function* (
    endpointId: B.EndpointId,
    botId: B.T3BotId | undefined,
    feature: "terminal" | "cua",
  ) {
    if (!botId) return;
    const bot = yield* bots.get(botId);
    if (
      !bot.enabled ||
      !bot.capabilities[feature] ||
      (bot.assignedEndpointId !== endpointId && !bot.endpointIds?.includes(endpointId))
    )
      return yield* new T3BotValidationError({ message: "The bot cannot use this endpoint." });
    return bot;
  });
  return {
    sql,
    bots,
    endpoints,
    commands,
    sessions,
    memories,
    skills,
    routines,
    routineRuns,
    inbox,
    saveInbox,
    resolve,
    history,
    assignedBot,
    subscribeInbox: () => Stream.fromPubSub(inboxHub),
  };
});
export class T3BotStore extends Context.Service<T3BotStore, Effect.Success<typeof make>>()(
  "t3/t3bot/T3BotStore",
) {}
export const layer = Layer.effect(T3BotStore, make);
