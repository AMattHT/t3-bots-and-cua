import { nativeCua } from "./nativeCua.ts";
import {
  EndpointConnectionConfig,
  type Endpoint,
  type EndpointOs,
  type EndpointShell,
} from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { processRunner, resolveShell, shellCommand } from "./process.ts";
import {
  boundedExecution,
  EndpointDriverError,
  type EndpointDriver,
  type Execution,
} from "./types.ts";

type Ssh = Extract<EndpointConnectionConfig, { transport: "ssh" }>;
const valid = Schema.is(EndpointConnectionConfig);
const target = Effect.fn("SshEndpointDriver.target")(function* (endpoint: Endpoint) {
  const config = endpoint.connection;
  if (config.transport !== "ssh" || !valid(config) || config.identityFile?.includes("%"))
    return yield* new EndpointDriverError({ stage: "ssh-target" });
  return { config, os: config.remoteOs ?? endpoint.os };
});
export function sshArguments(config: Ssh) {
  return [
    "-F",
    "none",
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ForwardAgent=no",
    ...(config.port ? ["-p", String(config.port)] : []),
    ...(config.username ? ["-l", config.username] : []),
    ...(config.identityFile ? ["-i", config.identityFile] : []),

    "--",
    config.host,
  ];
}
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const psQuote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
function remoteCommand(os: EndpointOs, shell: EndpointShell, command: string, cwd?: string) {
  if (os === "windows") {
    const cd = cwd ? "Set-Location -ErrorAction Stop -LiteralPath " + psQuote(cwd) + "; " : "";
    const script =
      shell === "cmd" ? "& cmd.exe /d /s /c " + psQuote(command) + "; exit $LASTEXITCODE" : command;
    const { file, args } = shellCommand(os, shell === "pwsh" ? "pwsh" : "powershell", cd + script);
    return [file, ...args].join(" ");
  }
  const { file, args } = shellCommand(os, shell, command);
  return (cwd ? "cd " + quote(cwd) + " && " : "") + "exec " + [file, ...args].map(quote).join(" ");
}
export const SshEndpointDriver = Effect.gen(function* () {
  const runner = yield* processRunner;

  const execute = Effect.fn("SshEndpointDriver.execute")(function* ({
    endpoint,
    request,
    output,
  }: Execution) {
    const { config, os } = yield* target(endpoint);
    const shell = resolveShell(os, request.shell);
    if (
      os === "windows"
        ? !["cmd", "powershell", "pwsh"].includes(shell)
        : !["bash", "zsh", "sh", "pwsh"].includes(shell)
    )
      return yield* new EndpointDriverError({ stage: "ssh-shell" });
    const command = remoteCommand(
      os,
      shell,
      request.command,
      request.cwd ?? endpoint.policy.defaultCwd,
    );
    // Windows OpenSSH often launches cmd.exe, which truncates commands past 8191 characters.
    if (os === "windows" && command.length > 8000) {
      const launcher = remoteCommand(
        os,
        shell === "pwsh" ? "pwsh" : "powershell",
        "& ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))))",
      );
      const payload = command.slice(command.lastIndexOf(" ") + 1);
      return yield* runner.run(
        "ssh",
        [...sshArguments(config), launcher],
        output,
        undefined,
        payload,
      );
    }
    return yield* runner.run("ssh", [...sshArguments(config), command], output);
  }, boundedExecution);
  const { openCuaAdapter, capabilities } = nativeCua(execute);
  const probe = Effect.fn("SshEndpointDriver.probe")(function* (endpoint: Endpoint) {
    const { config, os } = yield* target(endpoint);
    const query =
      os === "windows"
        ? remoteCommand(
            os,
            "powershell",
            "$env:PROCESSOR_ARCHITECTURE; Get-Command cmd,powershell,pwsh -ErrorAction SilentlyContinue | ForEach-Object { $_.Name -replace '\\.exe$','' }; exit 0",
          )
        : 'uname -m; for s in sh bash zsh pwsh; do if command -v "$s" >/dev/null; then echo "$s"; fi; done';
    const [machine, ...found] = (yield* runner.capture("ssh", [...sshArguments(config), query]))
      .toLowerCase()
      .split(/\r?\n/);
    const shells = (["bash", "sh", "zsh", "pwsh", "powershell", "cmd"] as const).filter((shell) =>
      found.includes(shell),
    );
    return {
      os,
      arch:
        machine === "amd64" || machine === "x86_64"
          ? "x64"
          : machine === "arm64" || machine === "aarch64"
            ? "arm64"
            : "unknown",
      health: { status: "online" },
      capabilities: {
        terminal: shells.length > 0,
        shells,
        ...(yield* capabilities(endpoint)),
      },
    } as const;
  });
  return { execute, probe, openCuaAdapter } satisfies EndpointDriver;
});
