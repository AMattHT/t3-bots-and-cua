import type { EndpointOs, EndpointShell } from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import type { OutputSink } from "../outputBuffer.ts";
import { EndpointDriverError } from "./types.ts";

export function resolveShell(os: EndpointOs, shell?: EndpointShell) {
  return shell && shell !== "auto"
    ? shell
    : os === "windows"
      ? "powershell"
      : os === "macos"
        ? "zsh"
        : "sh";
}
export function shellCommand(os: EndpointOs, shell: EndpointShell, command: string) {
  switch (resolveShell(os, shell)) {
    case "powershell":
    case "pwsh":
      return {
        file: shell === "pwsh" ? "pwsh" : "powershell.exe",
        args: [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(command, "utf16le").toString("base64"),
        ],
      };
    case "cmd":
      return { file: "cmd.exe", args: ["/d", "/s", "/c", command] };
    default:
      return { file: resolveShell(os, shell), args: ["-c", command] };
  }
}

export const processRunner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = Effect.fn("EndpointProcess.run")(
    function* (
      file: string,
      args: readonly string[],
      output: OutputSink,
      cwd?: string,
      stdin?: string,
    ) {
      const child = yield* spawner.spawn(
        ChildProcess.make(file, args, {
          stdin: stdin === undefined ? "ignore" : Stream.make(Buffer.from(stdin)),
          shell: false,
          cwd,
          forceKillAfter: 500,
          windowsHide: true,
        }),
      );
      const drain = (stream: "stdout" | "stderr") =>
        child[stream].pipe(
          Stream.decodeText(),
          Stream.runForEach((text) => Effect.sync(() => output(stream, text))),
        );
      const [code] = yield* Effect.all([child.exitCode, drain("stdout"), drain("stderr")], {
        concurrency: "unbounded",
      });
      return Number(code);
    },
    Effect.scoped,
    Effect.mapError((cause) => new EndpointDriverError({ stage: "process", cause })),
  );
  const capture = Effect.fn("EndpointProcess.capture")(
    function* (file: string, args: readonly string[]) {
      let text = "";
      const code = yield* run(file, args, (stream, data) => {
        if (stream === "stdout" && text.length <= 16384) text += data.slice(0, 16385);
      });
      if (code !== 0 || text.length > 16384)
        return yield* new EndpointDriverError({ stage: "discovery" });
      return text.trim();
    },
    Effect.timeoutOrElse({
      duration: 15000,
      orElse: () => Effect.fail(new EndpointDriverError({ stage: "discovery-timeout" })),
    }),
  );
  return { run, capture };
});
