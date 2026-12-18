#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const tests = [
  "apps/web/src/t3bot/",
  "apps/server/src/t3bot/t3bot.test.ts",
  "apps/server/src/mcp/toolkits/t3bot/handlers.test.ts",
  "apps/server/src/auth/RpcAuthorization.test.ts",
  "packages/contracts/src/rpc.test.ts",
  "apps/server/src/provider/AgentContextBudget.test.ts",
  "packages/t3bot-contracts/src/contracts.test.ts",
  "packages/t3-cua/src/t3cua.test.ts",
  "packages/endpoint-runtime/src/endpointRuntime.test.ts",
  "packages/shared/src/forkIdentity.test.ts",
  "packages/shared/src/cliRelease.test.ts",
  "apps/desktop/src/app/DesktopStartupRecovery.test.ts",
  "apps/desktop/src/updates/DesktopUpdates.test.ts",
  "apps/desktop/src/updates/githubUpdateFeed.test.ts",
  "apps/server/src/cli/update.test.ts",
  "apps/server/src/cloud/npmRelease.test.ts",
  "apps/server/src/cloud/selfUpdate.test.ts",
  "apps/server/src/cloud/pinnedRuntime.test.ts",
  "scripts/t3bot/sync-upstream.test.ts",
];

const paths = [
  "apps/web/package.json",
  "apps/web/src/t3bot/",
  "apps/web/src/routes/_chat.bots.tsx",
  "apps/web/src/routes/_chat.endpoints.tsx",
  "apps/web/src/routeTree.gen.ts",
  "apps/web/src/components/CommandPalette.tsx",
  "apps/web/src/components/sidebar/SidebarChrome.tsx",
  "apps/web/src/components/sidebar/mainAppLocation.ts",
  "apps/server/src/t3bot/",
  "apps/server/src/mcp/toolkits/t3bot/",
  "apps/server/src/auth/RpcAuthorization.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/observability/RpcInstrumentation.ts",
  "apps/server/src/provider/AgentContextBudget.test.ts",
  "apps/server/src/server.ts",
  "apps/server/src/ws.ts",
  "packages/contracts/src/t3botRpc.ts",
  "packages/contracts/src/t3botPermissions.ts",
  "packages/contracts/src/rpc.ts",
  "packages/contracts/src/clientRpcPermissions.ts",
  "packages/shared/src/t3McpToolPresentation.ts",
  "packages/t3bot-contracts/",
  "packages/t3-cua/",
  "packages/endpoint-runtime/",
  "packages/shared/src/forkIdentity.ts",
  "packages/shared/src/forkIdentity.test.ts",
  "packages/shared/src/cliRelease.ts",
  "apps/desktop/src/app/DesktopStartupRecovery.ts",
  "apps/desktop/src/updates/DesktopUpdates.ts",
  "apps/desktop/src/updates/githubUpdateFeed.test.ts",
  "apps/web/src/components/desktopUpdate.logic.ts",
  "apps/server/src/cli/update.ts",
  "apps/server/src/cloud/npmRelease.ts",
  "apps/server/src/cloud/pinnedRuntime.ts",
  "scripts/build-desktop-artifact.ts",
  "scripts/t3bot/",
];

class VerificationFailed extends Schema.TaggedError<VerificationFailed>()("VerificationFailed", {
  stage: Schema.String,
  exitCode: Schema.Int,
}) {}

export const verifyFork = Effect.fn("T3Bot.verifyFork")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  for (const args of [
    ["run", "check", ...paths],
    ["test", "run", ...tests],
  ]) {
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make("vp", args, {
        stdout: "inherit",
        stderr: "inherit",
        // The upstream CLI fixtures assert the default GitHub URL.
        env: { T3BOT_RELEASE_REPOSITORY: "pingdotgg/t3code" },
        extendEnv: true,
      }),
    );
    if (exitCode !== 0)
      return yield* new VerificationFailed({ stage: args.slice(0, 2).join(" "), exitCode });
  }
});

if (import.meta.main) {
  Command.run(
    Command.make("verify-fork", {}, () => verifyFork()),
    { version: "0.1.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
