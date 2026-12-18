import type { T3BotInputs } from "@t3tools/contracts";
import * as EndpointRuntime from "@t3tools/endpoint-runtime/EndpointRuntime";
import { redactSecrets } from "@t3tools/t3-cua/safety";
import * as B from "@t3tools/t3bot-contracts/index";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { now, unknownCapabilities } from "./T3BotDatabase.ts";
import { computeNextRoutineRunAt } from "./routineSchedule.ts";
import * as T3BotStore from "./T3BotStore.ts";
import { T3BotValidationError } from "./errors.ts";

const uuid = SecureRandom.uuidV4Unsafe;
function timestamps() {
  const time = now();
  return { createdAt: time, updatedAt: time };
}

export const make = Effect.gen(function* () {
  const { sql, bots, endpoints, memories, skills, routines } = yield* T3BotStore.T3BotStore;
  const runtime = yield* EndpointRuntime.EndpointRuntime;
  const peerLinks = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const syncPeerLinkEndpoints = Effect.fn("T3Bot.syncPeerLinkEndpoints")(function* () {
    const existing = yield* endpoints.list();
    if (Option.isNone(peerLinks)) return existing;
    const names = yield* peerLinks.value.names.pipe(Effect.orElseSucceed(() => []));
    if (!names.length) return existing;
    const byEnvId = new Map<string, B.Endpoint>();
    for (const endpoint of existing) {
      if (endpoint.connection.transport === "linked-environment") {
        byEnvId.set(endpoint.connection.environmentId, endpoint);
      }
    }
    let changed = false;
    for (const peer of names) {
      const current = byEnvId.get(peer.environmentId);
      if (!current) {
        yield* endpoints.save({
          id: B.EndpointId.make(`env:${peer.environmentId}`),
          name: peer.label,
          os: "linux",
          arch: "unknown",
          connection: { transport: "linked-environment", environmentId: peer.environmentId },
          policy: {
            approvalMode: "ask-risky",
            maxConcurrency: 4,
            commandTimeoutMs: 60_000,
            allowedCommandPrefixes: [],
            blockedCommandPatterns: [],
          },
          capabilities: unknownCapabilities,
          health: { status: "unknown" },
          ...timestamps(),
        });
        changed = true;
      } else if (current.id === `env:${peer.environmentId}` && current.name !== peer.label) {
        yield* endpoints.save({ ...current, name: peer.label, updatedAt: now() });
        changed = true;
      }
    }
    return changed ? yield* endpoints.list() : existing;
  });
  const listBots = () => bots.list(sql`ORDER BY is_primary DESC,rowid`);
  const threads = new Map<string, Set<B.T3BotId>>();
  function indexBot(bot: B.T3Bot, previous?: B.T3Bot) {
    if (previous?.threadId) {
      const ids = threads.get(previous.threadId);
      ids?.delete(previous.id);
      if (!ids?.size) threads.delete(previous.threadId);
    }
    if (bot.enabled && bot.threadId) {
      const ids = threads.get(bot.threadId) ?? new Set<B.T3BotId>();
      threads.set(bot.threadId, ids.add(bot.id));
    }
  }
  for (const bot of yield* listBots()) indexBot(bot);
  const saveBot = Effect.fn("T3Bot.saveBot")(function* (bot: B.T3Bot, previous?: B.T3Bot) {
    yield* sql.afterCommit(Effect.sync(() => indexBot(bot, previous)));
    for (const id of new Set([bot.assignedEndpointId, ...(bot.endpointIds ?? [])]))
      if (id) yield* endpoints.get(id);
    const [other] = yield* bots.list(
      sql`WHERE id != ${bot.id} ORDER BY is_primary DESC, rowid LIMIT 1`,
    );
    if (other?.primary && bot.primary)
      yield* bots.save({ ...other, primary: false, updatedAt: now() });
    if (other && !other.primary && !bot.primary) {
      yield* bots.save(bot);
      yield* bots.save({ ...other, primary: true, updatedAt: now() });
      return bot;
    }
    return yield* bots.save({ ...bot, primary: bot.primary || !other });
  });
  const createBot = Effect.fn("T3Bot.createBot")(function* (input: B.T3BotCreateInput) {
    return yield* saveBot({ ...input, id: B.T3BotId.make(uuid()), ...timestamps() });
  }, sql.withTransaction);
  const updateBot = Effect.fn("T3Bot.updateBot")(function* (input: B.T3BotUpdateInput) {
    const previous = yield* bots.get(input.id);
    return yield* saveBot({ ...previous, ...input, updatedAt: now() }, previous);
  }, sql.withTransaction);
  const deleteBot = Effect.fn("T3Bot.deleteBot")(function* (id: B.T3BotId) {
    const bot = yield* bots.get(id);
    if (
      (yield* sql`SELECT 1 FROM t3bot_routines r JOIN t3bot_routine_runs rr ON r.id=rr.routine_id WHERE r.bot_id=${id} AND rr.status IN ('queued','running') LIMIT 1`)
        .length
    )
      return yield* new T3BotValidationError({
        message: "Cancel active routines before deleting this bot.",
      });
    yield* bots.remove(id);
    yield* sql.afterCommit(Effect.sync(() => indexBot({ ...bot, enabled: false }, bot)));
    if (bot.primary) {
      const [next] = yield* bots.list(sql`ORDER BY rowid LIMIT 1`);
      if (next) yield* bots.save({ ...next, primary: true, updatedAt: now() });
    }
  }, sql.withTransaction);
  const createEndpoint = Effect.fn("T3Bot.createEndpoint")(function* (
    input: B.EndpointCreateInput,
  ) {
    return yield* endpoints.save({
      ...input,
      id: B.EndpointId.make(uuid()),
      arch: input.arch ?? "unknown",
      capabilities: unknownCapabilities,
      health: { status: "unknown" },
      ...timestamps(),
    });
  });
  const ensureIdle = Effect.fn("T3Bot.ensureIdle")(function* (id: B.EndpointId) {
    if (
      (yield* sql`SELECT 1 FROM t3bot_command_runs WHERE endpoint_id=${id} AND status IN ('running','pending-approval') LIMIT 1`)
        .length
    )
      return yield* new T3BotValidationError({
        message: "Finish pending commands before changing this endpoint.",
      });
  });
  const updateEndpoint = Effect.fn("T3Bot.updateEndpoint")(function* (
    input: B.EndpointUpdateInput,
  ) {
    yield* ensureIdle(input.id);
    const endpoint = yield* endpoints.get(input.id);
    return yield* endpoints.save({
      ...endpoint,
      ...input,
      ...(input.connection
        ? { capabilities: unknownCapabilities, health: { status: "unknown" as const } }
        : {}),
      updatedAt: now(),
    });
  }, sql.withTransaction);
  const deleteEndpoint = Effect.fn("T3Bot.deleteEndpoint")(function* (id: B.EndpointId) {
    yield* ensureIdle(id);
    for (const bot of yield* listBots()) {
      if (bot.assignedEndpointId !== id && !bot.endpointIds?.includes(id)) continue;
      yield* bots.save({
        ...bot,
        assignedEndpointId: bot.assignedEndpointId === id ? null : bot.assignedEndpointId,
        ...(bot.endpointIds
          ? { endpointIds: bot.endpointIds.filter((endpoint) => endpoint !== id) }
          : {}),
        updatedAt: now(),
      });
    }
    yield* endpoints.remove(id);
  }, sql.withTransaction);
  const probeEndpoint = Effect.fn("T3Bot.probeEndpoint")(function* (id: B.EndpointId) {
    const endpoint = yield* endpoints.get(id);
    const result = yield* runtime.probe(endpoint).pipe(Effect.result);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const latest = yield* endpoints.get(id);
        if (latest.updatedAt !== endpoint.updatedAt)
          return yield* new T3BotValidationError({ message: "Endpoint changed while probing." });
        const probe =
          result._tag === "Success"
            ? result.success
            : { health: { status: "offline" as const, lastCheckedAt: now() } };
        return yield* endpoints.save({ ...latest, ...probe, updatedAt: now() });
      }),
    );
  });
  const byBot = (id?: B.T3BotId) => (id ? sql`(bot_id=${id} OR bot_id IS NULL)` : sql`1=1`);
  const listMemories = (id?: B.T3BotId) =>
    memories.list(sql`WHERE ${byBot(id)} ORDER BY scope,key`);
  const searchMemories = (query: string, id?: B.T3BotId) =>
    memories.list(
      sql`WHERE ${byBot(id)} AND instr(lower(key || ' ' || (data ->> '$.content')),lower(${query}))>0 ORDER BY scope,key LIMIT 100`,
    );
  const saveMemory = Effect.fn("T3Bot.saveMemory")(function* (value: B.BotMemoryItem) {
    if (
      [value.key, value.content, value.source, value.key + "=" + value.content].some(
        (text) => redactSecrets(text) !== text,
      )
    )
      return yield* new T3BotValidationError({
        message: "Credentials cannot be saved in bot memory.",
      });
    return yield* memories.save(value);
  });
  const createMemory = Effect.fn("T3Bot.createMemory")(function* (
    input: T3BotInputs["memoryCreate"],
  ) {
    return yield* saveMemory({ ...input, id: uuid(), ...timestamps() });
  });
  const updateMemory = Effect.fn("T3Bot.updateMemory")(function* (
    input: T3BotInputs["memoryUpdate"],
  ) {
    return yield* saveMemory({ ...(yield* memories.get(input.id)), ...input, updatedAt: now() });
  }, sql.withTransaction);
  const listSkills = (id?: B.T3BotId) => skills.list(sql`WHERE ${byBot(id)}`);
  const createSkill = Effect.fn("T3Bot.createSkill")(function* (input: T3BotInputs["skillCreate"]) {
    return yield* skills.save({ ...input, id: uuid(), ...timestamps() });
  });
  const updateSkill = Effect.fn("T3Bot.updateSkill")(function* (input: T3BotInputs["skillUpdate"]) {
    return yield* skills.save({ ...(yield* skills.get(input.id)), ...input, updatedAt: now() });
  }, sql.withTransaction);
  const createRoutine = Effect.fn("T3Bot.createRoutine")(function* (
    input: T3BotInputs["routineCreate"],
  ) {
    const nextRunAt = computeNextRoutineRunAt(input, yield* Clock.currentTimeMillis);
    return yield* routines.save({
      ...input,
      id: uuid(),
      ...(nextRunAt ? { nextRunAt } : {}),
      ...timestamps(),
    });
  });
  const updateRoutine = Effect.fn("T3Bot.updateRoutine")(function* (
    input: T3BotInputs["routineUpdate"],
  ) {
    const merged = { ...(yield* routines.get(input.id)), ...input, updatedAt: now() };
    const nextRunAt = computeNextRoutineRunAt(merged, yield* Clock.currentTimeMillis);
    const { nextRunAt: _, ...withoutNext } = merged;
    return yield* routines.save(nextRunAt ? { ...withoutNext, nextRunAt } : withoutNext);
  }, sql.withTransaction);
  const buildBotPromptContext = Effect.fn("T3Bot.buildBotPromptContext")(function* (id: B.T3BotId) {
    const bot = yield* bots.get(id);
    const endpoint = bot.assignedEndpointId ? yield* endpoints.get(bot.assignedEndpointId) : null;
    const lines = [bot.name, bot.instructions, bot.boundaries ?? ""];
    if (endpoint)
      lines.push(
        `Endpoint ${endpoint.name} (${endpoint.id}), ${endpoint.os}/${endpoint.arch}, shells ${endpoint.capabilities.shells.join(", ") || "unknown"}, CUA ${endpoint.capabilities.cuaAvailable ? "available" : "unavailable"}.`,
      );
    if (bot.capabilities.memory)
      for (const m of yield* memories.list(
        sql`WHERE ${byBot(id)} AND data ->> '$.enabled'=1 ORDER BY scope,key LIMIT 100`,
      ))
        lines.push(`Memory (${m.scope}) ${m.key} = ${m.content}`);
    if (bot.capabilities.skills)
      for (const s of yield* skills.list(sql`WHERE ${byBot(id)} AND status='ready' LIMIT 100`))
        lines.push(
          `Skill ${s.name} (${s.requiresApproval ? "approval required" : "ready"})\n${s.description}\n${s.steps.join("\n")}`,
        );
    return lines.filter(Boolean).join("\n").slice(0, 32768);
  });
  return {
    isBotThread: (threadId: string) => threads.has(threadId),
    botForThread: (threadId: string, id?: B.T3BotId) => {
      const ids = threads.get(threadId);
      if (id) return ids?.has(id) ? id : undefined;
      return ids?.size === 1 ? ids.values().next().value : undefined;
    },
    listBots,
    getBot: bots.get,
    createBot,
    updateBot,
    deleteBot,
    buildBotPromptContext,
    listEndpoints: syncPeerLinkEndpoints,
    getEndpoint: endpoints.get,
    createEndpoint,
    updateEndpoint,
    deleteEndpoint,
    probeEndpoint,
    listMemories,
    getMemory: memories.get,
    createMemory,
    updateMemory,
    deleteMemory: memories.remove,
    searchMemories,
    listSkills,
    getSkill: skills.get,
    createSkill,
    updateSkill,
    deleteSkill: skills.remove,
    listRoutines: (id?: B.T3BotId) => routines.list(sql`WHERE ${byBot(id)}`),
    getRoutine: routines.get,
    createRoutine,
    updateRoutine,
    deleteRoutine: Effect.fn("T3Bot.deleteRoutine")(function* (id: string) {
      if (
        (yield* sql`SELECT 1 FROM t3bot_routine_runs WHERE routine_id=${id} AND status IN ('queued','running') LIMIT 1`)
          .length
      )
        return yield* new T3BotValidationError({
          message: "Cancel the active run before deleting this routine.",
        });
      yield* routines.remove(id);
    }, sql.withTransaction),
  };
});
