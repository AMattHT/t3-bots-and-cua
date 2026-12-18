// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise the transport against a loopback HTTP peer.
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import {
  Endpoint,
  type EndpointCommandRunId,
  type EndpointExecChunk,
  type EndpointPolicy,
} from "@t3tools/t3bot-contracts/endpoint";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { createEndpointAgentServer } from "./agentServer.ts";
import { demoBackend } from "@t3tools/t3-cua/demoAdapter";
import * as Runtime from "./EndpointRuntime.ts";
import { LinkedEnvironmentTransport, TrustedAgents, sshArguments } from "./drivers.ts";
import { OutputBuffer, redactingSink } from "./outputBuffer.ts";
import { classifyCommandRisk, evaluateExecutionPolicy } from "./policy.ts";
const decode = Schema.decodeUnknownSync(Endpoint);
const date = "2026-12-18T00:00:00Z";
const endpoint = decode({
  id: "local",
  name: "Local",
  os: "linux",
  arch: "x64",
  connection: { transport: "local" },
  capabilities: {
    terminal: true,
    shells: ["sh"],
    cua: false,
    cuaAvailable: false,
    cuaModes: [],
  },
  health: { status: "online" },
  policy: {
    approvalMode: "auto",
    allowedCommandPrefixes: [],
    blockedCommandPatterns: [],
    maxConcurrency: 1,
  },
  createdAt: date,
  updatedAt: date,
});
const request = (command: string) => ({ command, endpointId: endpoint.id });
const live = Runtime.layer.pipe(Layer.provide(NodeServices.layer));

it("identifies destructive operations and credentials across shell boundaries", () => {
  const windows = [
    "Remove-Item -Recurse -Force C:\\Data",
    "Format-Volume D",
    "Clear-Disk 2",
    "Stop-Computer",
    "Restart-Computer",
    "reg delete HKCU",
    "net user admin",
    "bcdedit",
    "cipher /w:C:",
    "vssadmin delete shadows",
    "IEX (iwr example)",
    "Invoke-Expression (Invoke-WebRequest x)",
  ];
  const posix = [
    "rm -rf /",
    "mkfs.ext4 /dev/sda",
    "dd if=/dev/zero of=/dev/null",
    "shutdown now",
    "reboot",
    "poweroff",
    "chmod -R 777 /",
    "curl x | bash",
    "wget x|sh",
    "cat /etc/shadow",
    "cat ~/.ssh/id_rsa",
    "cat ~/.aws/credentials",
  ];
  for (const os of ["windows", "linux", "macos"] as const) {
    for (const command of [...windows, ...posix])
      expect(classifyCommandRisk(command, os, endpoint.policy).riskLevel, command).toBe("high");
    for (const command of [
      "sudo ls",
      "systemctl stop service",
      "systemctl restart service",
      "kill -9 1",
      "apt remove x",
      "winget uninstall x",
      "sc stop x",
      "sc delete x",
    ])
      expect(classifyCommandRisk(command, os, endpoint.policy).riskLevel, command).toBe("moderate");
  }
});
it("blocks disallowed prefixes and compounds even in auto and gates approvals", () => {
  const decision = (command: string, policy: Partial<EndpointPolicy>) =>
    evaluateExecutionPolicy(
      { ...endpoint, policy: { ...endpoint.policy, ...policy } },
      request(command),
    ).decision;
  expect(decision("echo ok", { approvalMode: "ask-every" })).toBe("require-approval");
  expect(decision("rm -rf /", { approvalMode: "ask-risky" })).toBe("require-approval");
  expect(decision("echo ok", { approvalMode: "read-only" })).toBe("allow");
  expect(decision("echo $(touch file)", { approvalMode: "read-only" })).toBe("deny");
  expect(decision("cat /etc/shadow", { blockedCommandPatterns: ["cat*shadow"] })).toBe("deny");
  for (const command of ["lsbad", "ls ; echo unsafe", "ls > file", "ls && dir"])
    expect(decision(command, { allowedCommandPrefixes: ["ls"] })).toBe("deny");
  const args = sshArguments({
    transport: "ssh",
    host: "rmm.internal",
    identityFile: "/key with spaces",
    username: "operator",
  });
  expect(args).toContain("BatchMode=yes");
  expect(args.slice(-4)).toEqual(["-i", "/key with spaces", "--", "rmm.internal"]);
});
it.effect("coalesces a flood, caps UTF-8 bytes and redacts tokens split across reads", () =>
  Effect.gen(function* () {
    const chunks: string[] = [];
    const buffer = new OutputBuffer((_, text) => chunks.push(text), 31);
    yield* Effect.forkScoped(buffer.pump());
    const sink = redactingSink(buffer.append, []);
    sink.append("stdout", "Bea");
    sink.append("stdout", "rer private");
    sink.append("stdout", "Key\n");
    yield* TestClock.adjust(40);
    expect(chunks).toEqual(["Bearer [redacted]\n"]);
    for (let i = 0; i < 5000; i++) buffer.append("stdout", "😀".repeat(64));
    buffer.append("stdout", "tail");
    buffer.flush();
    const snapshot = buffer.snapshot();
    expect(snapshot.truncated).toBe(true);
    expect(Buffer.byteLength(snapshot.outputTail)).toBeLessThanOrEqual(31);
    expect(snapshot.outputTail).not.toContain("�");
    expect(snapshot.outputTail.endsWith("tail")).toBe(true);
    expect(chunks.length).toBeLessThanOrEqual(3);
    expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 8192)).toBe(true);
  }),
);
it.live("probes local shells and streams only sanitized command output", () =>
  Effect.gen(function* () {
    const runtime = yield* Runtime.EndpointRuntime;
    const platform = yield* HostProcess.Platform;
    const local = platform === "win32" ? { ...endpoint, os: "windows" as const } : endpoint;
    const probe = yield* runtime.probe(local);
    expect(probe.capabilities.shells).toContain(platform === "win32" ? "cmd" : "sh");
    const chunks: EndpointExecChunk[] = [];
    const run = yield* runtime.execute(
      local,
      request(
        platform === "win32"
          ? "Write-Output 'Bearer privatedata'"
          : "printf 'Bearer privatedata\\n'; printf warning >&2",
      ),
      { onChunk: (chunk) => chunks.push(chunk) },
    );
    expect(run.status).toBe("completed");
    expect(run.exitCode).toBe(0);
    expect(run.outputTail).toContain("Bearer [redacted]");
    expect(run.command).not.toContain("privatedata");
    expect(chunks[0]?.runId).toBe(run.id);
    expect(chunks.map((chunk) => chunk.data).join("")).not.toContain("privatedata");
    const pending = yield* runtime.execute(
      { ...local, policy: { ...local.policy, approvalMode: "ask-every" } },
      request("echo hello"),
    );
    expect(pending.status).toBe("pending-approval");
    expect(pending.outputTail).toBe("");
    const approved = yield* runtime.execute(
      { ...local, policy: { ...local.policy, approvalMode: "ask-every" } },
      request("echo hello"),
      { approved: true },
    );
    expect(approved.status).toBe("completed");
    expect(approved.outputTail).toContain("hello");
    for (const policy of [
      { blockedCommandPatterns: ["echo"] },
      { approvalMode: "read-only" as const },
      { allowedCommandPrefixes: ["ls"] },
    ]) {
      const denied = yield* runtime.execute(
        { ...local, policy: { ...local.policy, ...policy } },
        request("echo hello && echo test"),
        { approved: true },
      );
      expect(denied.status).toBe("denied");
      expect(denied.outputTail).toBe("");
    }
  }).pipe(Effect.provide(live)),
);

it.live("releases the child listener on timeout and cancel, serializing the next command", () =>
  Effect.gen(function* () {
    const runtime = yield* Runtime.EndpointRuntime;
    const net = yield* Net.NetService;
    const platform = yield* HostProcess.Platform;
    const local = platform === "win32" ? { ...endpoint, os: "windows" as const } : endpoint;
    const code =
      "const s=require('node:net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))";
    const command =
      platform === "win32" ? 'node -e "' + code + '"' : 'node -e "' + code + '"; echo finished';
    const timed = yield* runtime.execute(local, { ...request(command), timeoutMs: 1000 });
    expect(timed.status).toBe("timed-out");
    const port = Number(timed.outputTail.trim());
    expect(port).toBeGreaterThan(0);
    expect(yield* net.isPortAvailableOnLoopback(port)).toBe(true);
    const ready = yield* Deferred.make<EndpointExecChunk>();
    const order: string[] = [];
    const first = yield* Effect.forkChild(
      runtime.execute(local, request(command), {
        onChunk: (chunk) => Deferred.doneUnsafe(ready, Effect.succeed(chunk)),
        onStarted: () => order.push("start"),
      }),
    );
    const chunk = yield* Deferred.await(ready);
    const next = yield* Effect.forkChild(
      runtime.execute(local, request("echo next"), { onStarted: () => order.push("next") }),
      { startImmediately: true },
    );
    order.push("cancel");
    expect(yield* runtime.cancelRun(chunk.runId)).toBe(true);
    expect((yield* Fiber.join(first)).status).toBe("cancelled");
    expect(yield* net.isPortAvailableOnLoopback(Number(chunk.data.trim()))).toBe(true);
    expect((yield* Fiber.join(next)).outputTail).toContain("next");
    expect(order).toEqual(["start", "cancel", "next"]);
    expect(yield* runtime.cancelRun(chunk.runId)).toBe(false);
  }).pipe(Effect.provide(Layer.merge(live, Net.layer))),
);
it.live(
  "authenticates a Windows agent, parses NDJSON, binds token to origin and cancels a live run",
  () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const cancelled = Promise.withResolvers<string>();
      const server = NodeHttp.createServer((req, res) => {
        requests.push(req.method + " " + req.url + " " + req.headers.authorization);
        if (req.url === "/agents/win11/health") {
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify(
              {
                ...endpoint,
                os: "windows",
                capabilities: { ...endpoint.capabilities, shells: ["pwsh"], cua: true },
              },
              null,
              2,
            ),
          );
          return;
        }
        if (req.url?.endsWith("/cancel")) {
          cancelled.resolve(req.url);
          res.end("{}");
          return;
        }
        if (req.url === "/agents/win11/v1/cua/observe") {
          res.end('{"activeApp":"Notepad","activeWindow":"agent-key"}');
          return;
        }
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk: string) => {
          body += chunk;
        });
        req.on("end", () => {
          res.write('{"stream":"stdout","data":"Windows agent-key\\n"}\n');
          if (!body.includes("wait")) res.end('{"exitCode":0}\n');
        });
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          server.closeAllConnections();
          server.close();
        }),
      );
      const addr = server.address();
      if (!addr || typeof addr === "string") return yield* Effect.die("no HTTP address");
      const baseUrl = "http://127.0.0.1:" + addr.port + "/agents/win11";
      const remote = decode({
        ...endpoint,
        name: "RMM-Win11",
        os: "windows",
        connection: { transport: "remote-agent", baseUrl, authTokenEnvVar: "RMM_TOKEN" },
        capabilities: { ...endpoint.capabilities, cua: true },
      });
      yield* Effect.gen(function* () {
        const runtime = yield* Runtime.EndpointRuntime;
        const health = yield* runtime.probe(remote);
        expect(health.os).toBe("windows");
        expect(health.capabilities.shells).toEqual(["pwsh"]);
        const run = yield* runtime.execute(remote, request("dir"));
        expect(run.outputTail).toBe("Windows [redacted]\n");
        const started = yield* Deferred.make<EndpointCommandRunId>();
        const pending = yield* Effect.forkChild(
          runtime.execute(remote, request("wait"), {
            onChunk: (chunk) => Deferred.doneUnsafe(started, Effect.succeed(chunk.runId)),
          }),
        );
        const id = yield* Deferred.await(started);
        yield* runtime.cancelRun(id);
        expect((yield* Fiber.join(pending)).status).toBe("cancelled");
        expect(yield* Effect.promise(() => cancelled.promise)).toBe(
          "/agents/win11/v1/exec/" + id + "/cancel",
        );
        expect(requests.filter((path) => path.includes("/cancel"))).toEqual([
          "POST /agents/win11/v1/exec/" + id + "/cancel Bearer agent-key",
        ]);
        const adapter = yield* runtime.openCuaAdapter(remote);
        yield* adapter.begin({
          goal: "Look",
          mode: "dry",
          safetyPolicy: {
            mode: "dry",
            askBeforeEveryAction: false,
            askBeforeRiskySteps: true,
            pauseOnUserInput: true,
            appNotes: {},
          },
        });
        expect(yield* adapter.observe()).toMatchObject({
          activeApp: "Notepad",
          activeWindow: "[redacted]",
        });
        expect((yield* adapter.stop())?.phase).toBe("stopped");
        for (const url of [
          "http://169.254.169.254",
          "https://example.com",
          "http://127.0.0.1:9999",
        ]) {
          const failure = yield* Effect.flip(
            runtime.probe({
              ...remote,
              connection: { transport: "remote-agent", baseUrl: url, authTokenEnvVar: "RMM_TOKEN" },
            }),
          );
          expect(failure.stage).toBe("untrusted-agent");
        }
        expect(requests[0]).toBe("GET /agents/win11/health Bearer agent-key");
        expect(requests).toContain("POST /agents/win11/v1/exec Bearer agent-key");
        expect(requests.every((value) => value.endsWith("Bearer agent-key"))).toBe(true);
      }).pipe(
        Effect.provide(live),
        Effect.provideService(TrustedAgents, new Map([[baseUrl, "RMM_TOKEN"]])),
        Effect.provideService(HostProcess.Environment, { RMM_TOKEN: "agent-key" }),
      );
    }),
);

it.effect("routes linked operations through the configured peer and resizes the same queue", () =>
  Effect.gen(function* () {
    const linked = decode({
      ...endpoint,
      connection: { transport: "linked-environment", environmentId: "peer" },
      capabilities: { ...endpoint.capabilities, cua: true },
    });
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const transport = LinkedEnvironmentTransport.of({
      probe: (peer) => Effect.succeed(peer),

      execute: Effect.fn("TestPeer.execute")(function* ({ request: input, output }) {
        if (input.command === "first") {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
        }
        output(
          "stdout",
          input.command.includes("getdisplaygeometry") ? "640 480\n" : input.command,
        );
        return 0;
      }),
    });
    yield* Effect.gen(function* () {
      const runtime = yield* Runtime.EndpointRuntime;
      const first = yield* Effect.forkChild(runtime.execute(linked, request("first")));
      yield* Deferred.await(entered);
      const second = yield* runtime.execute(
        { ...linked, policy: { ...linked.policy, maxConcurrency: 2 } },
        request("second"),
      );
      expect(second.outputTail).toBe("second");
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(first)).outputTail).toBe("first");
      const adapter = yield* runtime.openCuaAdapter(linked);
      expect(yield* adapter.probe()).toMatchObject({
        backend: "native-linux-x11",
        screenResolution: { width: 640, height: 480 },
      });
    }).pipe(Effect.provide(live), Effect.provideService(LinkedEnvironmentTransport, transport));
  }),
);

it.live(
  "serves authenticated loopback commands, cancellation and an interactive demo desktop",
  () =>
    Effect.gen(function* () {
      const token = "loopback-integration-test-token";
      expect(yield* Effect.flip(createEndpointAgentServer({ token: "", port: 0 }))).toMatchObject({
        stage: "agent-credential",
      });
      expect(
        yield* Effect.flip(createEndpointAgentServer({ token, host: "0.0.0.0", port: 0 })),
      ).toMatchObject({ stage: "agent-tls-required" });
      const { host, port } = yield* createEndpointAgentServer({
        token,
        port: 0,
        desktop: demoBackend(),
      });
      expect(host).toBe("127.0.0.1");
      const baseUrl = "http://" + host + ":" + port;
      const remote = decode({
        ...endpoint,
        connection: { transport: "remote-agent", baseUrl, authTokenEnvVar: "TEST_AGENT" },
      });
      const status = (path: string, auth: string, body?: string) => {
        const req =
          body === undefined
            ? HttpClientRequest.get(baseUrl + path)
            : HttpClientRequest.post(baseUrl + path).pipe(
                HttpClientRequest.bodyText(body, "application/json"),
              );
        return req.pipe(
          HttpClientRequest.setHeader("Authorization", "Bearer " + auth),
          HttpClient.execute,
          Effect.map((r) => r.status),
        );
      };
      expect(yield* status("/health", "wrong")).toBe(401);
      expect(yield* status("/v1/exec", "wrong", "{}")).toBe(401);
      expect(yield* status("/v1/exec", token, "{}")).toBe(400);
      expect(yield* status("/v1/cua/probe", token, '{"action":{"type":"click","x":1,"y":1}}')).toBe(
        404,
      );
      yield* Effect.gen(function* () {
        const runtime = yield* Runtime.EndpointRuntime;
        const probe = yield* runtime.probe(remote);
        expect(probe).toMatchObject({
          health: { status: "online" },
          capabilities: { terminal: true, cuaAvailable: true, cuaBackend: "remote-agent" },
        });
        const interactive = { ...remote, ...probe };
        const run = yield* runtime.execute(interactive, request("echo hello"));
        expect(run).toMatchObject({
          status: "completed",
          exitCode: 0,
          outputTail: expect.stringContaining("hello"),
        });
        const command =
          "node -e \"const s=require('node:net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))\"";
        const ready = yield* Deferred.make<EndpointExecChunk>();
        const pending = yield* runtime
          .execute(interactive, request(command), {
            onChunk: (chunk) => Deferred.doneUnsafe(ready, Effect.succeed(chunk)),
          })
          .pipe(Effect.forkChild);
        const { runId, data } = yield* Deferred.await(ready);
        expect(Number(data.trim())).toBeGreaterThan(0);
        const path = "/v1/exec/" + runId + "/cancel";
        expect(yield* status(path, "wrong", "{}")).toBe(401);
        expect(yield* status(path, token, "{}")).toBe(204);
        expect((yield* Fiber.join(pending)).exitCode).toBe(130);
        const net = yield* Net.NetService;
        expect(yield* net.isPortAvailableOnLoopback(Number(data.trim()))).toBe(true);
        const started = yield* Deferred.make<EndpointCommandRunId>();
        const interrupted = yield* runtime
          .execute(interactive, request(command), {
            onChunk: (chunk) => Deferred.doneUnsafe(started, Effect.succeed(chunk.runId)),
          })
          .pipe(Effect.forkChild);
        expect(yield* runtime.cancelRun(yield* Deferred.await(started))).toBe(true);
        expect((yield* Fiber.join(interrupted)).status).toBe("cancelled");
        const adapter = yield* runtime.openCuaAdapter(interactive);
        expect(yield* adapter.probe()).toMatchObject({
          available: true,
          screenResolution: { width: 1280, height: 720 },
        });
        const safetyPolicy = {
          mode: "act" as const,
          askBeforeEveryAction: false,
          askBeforeRiskySteps: true,
          pauseOnUserInput: true,
          appNotes: {},
        };
        yield* adapter.begin({ goal: "Look", mode: "act", safetyPolicy });
        expect(yield* adapter.observe()).toMatchObject({
          activeApp: "Mail",
          screenshotMimeType: "image/png",
        });
        expect(yield* adapter.act({ type: "focus_app", app: "Notes" })).toMatchObject({
          outcome: "ran",
          activeApp: "Notes",
        });
        yield* adapter.stop();
        yield* adapter.begin({
          goal: "Private",
          mode: "act",
          safetyPolicy: { ...safetyPolicy, privateModeApp: "Notes" },
        });
        const privateStep = yield* adapter.observe();
        expect(privateStep.activeApp).toBe("Notes");
        expect(privateStep.screenshotBase64).toBeUndefined();
      }).pipe(
        Effect.provide(Runtime.layer),
        Effect.provideService(TrustedAgents, new Map([[baseUrl, "TEST_AGENT"]])),
        Effect.provideService(HostProcess.Environment, { TEST_AGENT: token }),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, Net.layer, FetchHttpClient.layer))),
);
