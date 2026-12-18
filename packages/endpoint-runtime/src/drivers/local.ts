import * as HostProcess from "@t3tools/shared/HostProcess";
import type { DesktopBackend } from "@t3tools/t3-cua/backend";
import type { Endpoint, EndpointShell } from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import { nativeCua } from "./nativeCua.ts";

import { processRunner, shellCommand, resolveShell } from "./process.ts";
import {
  boundedExecution,
  EndpointDriverError,
  type EndpointDriver,
  type Execution,
} from "./types.ts";

export const makeLocalEndpointDriver = Effect.fn("LocalEndpointDriver.make")(function* (
  override?: DesktopBackend,
) {
  const runner = yield* processRunner;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
  const execute = Effect.fn("LocalEndpointDriver.execute")(function* ({
    endpoint,
    request,
    output,
  }: Execution) {
    if (endpoint.connection.transport !== "local")
      return yield* new EndpointDriverError({ stage: "transport" });
    const shell = resolveShell(
      os,
      request.shell && request.shell !== "auto" ? request.shell : endpoint.connection.defaultShell,
    );
    const { file, args } = shellCommand(os, shell, request.command);
    return yield* runner.run(file, args, output, request.cwd ?? endpoint.policy.defaultCwd);
  }, boundedExecution);
  const { openCuaAdapter, capabilities, desktop } = nativeCua(execute, os, override);
  const probe = Effect.fn("LocalEndpointDriver.probe")(function* (endpoint: Endpoint) {
    const candidates: EndpointShell[] =
      os === "windows" ? ["cmd", "powershell", "pwsh"] : ["bash", "sh", "zsh", "pwsh"];
    const shells = yield* Effect.filter(
      candidates,
      (shell) => {
        const { file, args } = shellCommand(os, shell, "exit 0");
        return Effect.isSuccess(runner.capture(file, args));
      },
      { concurrency: 4 },
    );
    return {
      os,
      arch: arch === "x64" || arch === "arm64" ? arch : "unknown",
      health: { status: "online" },
      capabilities: {
        terminal: shells.length > 0,
        shells,
        ...(yield* capabilities(endpoint)),
      },
    } as const;
  });
  const driver = { execute, probe, openCuaAdapter } satisfies EndpointDriver;
  return { ...driver, desktop, os } as const;
});
export const LocalEndpointDriver = makeLocalEndpointDriver();
