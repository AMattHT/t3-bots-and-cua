import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  EndpointId,
  T3BotId,
  type Endpoint,
  type T3Bot,
  type CuaSafetyPolicy,
} from "@t3tools/t3bot-contracts/index";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { T3BotValidationError } from "./errors.ts";

export class T3BotDatabase extends Context.Service<T3BotDatabase, SqlClient.SqlClient>()(
  "t3/t3bot/T3BotDatabase",
) {}

export const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export const now = () => DateTime.formatIso(DateTime.nowUnsafe());
export const balanced: CuaSafetyPolicy = {
  mode: "act",
  askBeforeEveryAction: false,
  askBeforeRiskySteps: true,
  pauseOnUserInput: true,
  appNotes: {},
};
export const unknownCapabilities = {
  terminal: true,
  shells: [],
  cua: false,
  cuaAvailable: false,
  cuaModes: [],
} as const;

const row =
  "id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id') = id)";
const owner = "bot_id TEXT AS (data ->> '$.botId')";
const owned = `${owner} REFERENCES t3bot_bots(id) ON DELETE CASCADE`;
const endpoint = "endpoint_id TEXT AS (data ->> '$.endpointId')";
const started = "started_at TEXT AS (data ->> '$.startedAt')";
const status = "status TEXT AS (data ->> '$.status')";
const versionOne = [
  `CREATE TABLE t3bot_endpoints (${row})`,
  `CREATE TABLE t3bot_bots (${row}, endpoint_id TEXT AS (data ->> '$.assignedEndpointId') REFERENCES t3bot_endpoints(id), is_primary INTEGER AS (data ->> '$.primary'))`,
  "CREATE UNIQUE INDEX one_primary ON t3bot_bots(is_primary) WHERE is_primary=1",
  `CREATE TABLE t3bot_command_runs (${row}, ${endpoint}, ${owner}, ${started}, ${status}, request TEXT)`,
  "CREATE INDEX commands_endpoint ON t3bot_command_runs(endpoint_id,started_at DESC)",
  "CREATE INDEX commands_bot ON t3bot_command_runs(bot_id,started_at DESC)",
  "CREATE INDEX commands_time ON t3bot_command_runs(started_at DESC)",
  "CREATE INDEX commands_active ON t3bot_command_runs(status,endpoint_id) WHERE status IN ('running','pending-approval')",
  `CREATE TABLE t3bot_cua_sessions (${row}, ${endpoint}, ${owner}, updated_at TEXT AS (data ->> '$.updatedAt'), finished_at TEXT AS (data ->> '$.finishedAt'))`,
  "CREATE INDEX cua_endpoint ON t3bot_cua_sessions(endpoint_id,updated_at DESC)",
  "CREATE INDEX cua_bot ON t3bot_cua_sessions(bot_id,updated_at DESC)",
  "CREATE INDEX cua_time ON t3bot_cua_sessions(updated_at DESC)",
  "CREATE UNIQUE INDEX cua_active ON t3bot_cua_sessions(endpoint_id) WHERE finished_at IS NULL",
  `CREATE TABLE t3bot_memories (${row}, ${owned}, scope TEXT AS (data ->> '$.scope'), key TEXT AS (data ->> '$.key'))`,
  "CREATE INDEX memories_scope ON t3bot_memories(scope,key)",
  "CREATE INDEX memories_bot ON t3bot_memories(bot_id)",
  `CREATE TABLE t3bot_skills (${row}, ${owned}, ${status})`,
  "CREATE INDEX skills_bot ON t3bot_skills(bot_id,status)",
  `CREATE TABLE t3bot_routines (${row}, ${owned}, enabled INTEGER AS (data ->> '$.enabled'))`,
  "CREATE INDEX routines_bot ON t3bot_routines(bot_id,enabled)",
  `CREATE TABLE t3bot_routine_runs (${row}, thread TEXT, ${started}, ${status}, routine_id TEXT AS (data ->> '$.routineId') REFERENCES t3bot_routines(id) ON DELETE CASCADE)`,
  "CREATE INDEX routine_history ON t3bot_routine_runs(routine_id,started_at DESC)",
  "CREATE UNIQUE INDEX routine_active ON t3bot_routine_runs(routine_id) WHERE status IN ('queued','running')",
  `CREATE TABLE t3bot_inbox (${row}, ${status}, created_at TEXT AS (data ->> '$.createdAt'))`,
  "CREATE INDEX inbox_status ON t3bot_inbox(status,created_at DESC)",
  "CREATE INDEX inbox_priority ON t3bot_inbox((status='pending') DESC,created_at DESC)",
];

const initialize = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA busy_timeout = 5000`;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* sql`PRAGMA journal_mode = WAL`;
  yield* sql`PRAGMA synchronous = NORMAL`;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [version] = yield* sql<{ user_version: number }>`PRAGMA user_version`;
      if (version?.user_version === 0) {
        for (const ddl of versionOne) yield* sql.unsafe(ddl);
        yield* sql`PRAGMA user_version = 1`;
      } else if (version?.user_version !== 1)
        return yield* new T3BotValidationError({ message: "Unsupported T3-Bot database version." });
      const time = now();
      yield* sql`UPDATE t3bot_command_runs SET data=json_set(data,'$.status','cancelled','$.finishedAt',${time}) WHERE status='running'`;
      yield* sql`UPDATE t3bot_cua_sessions SET data=json_remove(json_set(data,'$.phase','stopped','$.updatedAt',${time},'$.finishedAt',${time}),'$.pendingConfirmation') WHERE finished_at IS NULL`;
      yield* sql`UPDATE t3bot_inbox SET data=json_set(data,'$.status','dismissed','$.resolvedAt',${time}) WHERE status='pending' AND data ->> '$.kind'='cua-confirmation'`;
      if (
        (yield* sql`SELECT 1 FROM t3bot_bots UNION ALL SELECT 1 FROM t3bot_endpoints LIMIT 1`)
          .length
      )
        return;
      const platform = yield* HostProcess.Platform;
      const arch = yield* HostProcess.Architecture;
      const local: Endpoint = {
        id: EndpointId.make("local"),
        name: "Local Machine",
        connection: { transport: "local" },
        os: platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux",
        arch: arch === "arm64" || arch === "x64" ? arch : "unknown",
        health: { status: "unknown" },
        capabilities: unknownCapabilities,
        policy: {
          approvalMode: "ask-risky",
          maxConcurrency: 2,
          commandTimeoutMs: 60000,
          allowedCommandPrefixes: [],
          blockedCommandPatterns: [],
        },
        createdAt: time,
        updatedAt: time,
      };
      const assistant: T3Bot = {
        id: T3BotId.make("assistant"),
        name: "Assistant",
        role: "endpoint-operator",
        avatar: { shape: "orb", color: "blue" },
        autonomy: "ask-risky",
        capabilities: {
          terminal: true,
          cua: true,
          files: true,
          memory: true,
          skills: true,
          routines: true,
          delegateBots: false,
        },
        instructions: "Assist the user on the assigned endpoint.",
        assignedEndpointId: local.id,
        cuaSafetyPolicy: balanced,
        primary: true,
        pinned: true,
        hidden: false,
        enabled: true,
        createdAt: time,
        updatedAt: time,
      };
      yield* sql`INSERT INTO t3bot_endpoints(id,data) VALUES (${local.id},${yield* encode(local)})`;
      yield* sql`INSERT INTO t3bot_bots(id,data) VALUES (${assistant.id},${yield* encode(assistant)})`;
    }),
  );
  return sql;
});
const layerFile = (filename: string) =>
  Layer.effect(T3BotDatabase, initialize).pipe(
    Layer.provide(NodeSqliteClient.layer({ filename, writerWorker: true })),
  );
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(stateDir, { recursive: true, mode: 0o700 });
    return layerFile(path.join(stateDir, "t3bot.sqlite"));
  }),
);
