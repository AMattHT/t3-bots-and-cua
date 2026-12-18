import {
  CuaError,
  nativeBackend,
  type DesktopBackend,
  type NativeCommand,
} from "@t3tools/t3-cua/backend";
import { CuaController } from "@t3tools/t3-cua/controller";
import {
  EndpointCommandRunId,
  type Endpoint,
  type EndpointOs,
} from "@t3tools/t3bot-contracts/endpoint";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type { EndpointDriver } from "./types.ts";

export function nativeCua(
  execute: EndpointDriver["execute"],
  localOs?: EndpointOs,
  override?: DesktopBackend,
) {
  function desktop(endpoint: Endpoint) {
    if (override) return override;
    const os =
      localOs ??
      (endpoint.connection.transport === "ssh" ? endpoint.connection.remoteOs : undefined) ??
      endpoint.os;
    return nativeBackend(
      os,
      Effect.fn("NativeCua.execute")(function* (input: NativeCommand) {
        let stdout = "";
        const limit = 3 * 1024 * 1024;
        const result = yield* execute({
          endpoint,
          runId: EndpointCommandRunId.make(SecureRandom.uuidV4Unsafe()),
          request: { endpointId: endpoint.id, ...input, timeoutMs: 30000 },
          output: (stream, data) => {
            if (stream === "stdout" && stdout.length <= limit) stdout += data.slice(0, limit + 1);
          },
        }).pipe(Effect.mapError((cause) => new CuaError({ stage: "unavailable", cause })));
        if (result === "timed-out") return yield* new CuaError({ stage: "timeout" });
        if (result !== 0)
          return yield* new CuaError({ stage: result === 73 ? "private-mode" : "action" });
        if (stdout.length > limit) return yield* new CuaError({ stage: "response" });
        return stdout;
      }),
    );
  }
  const openCuaAdapter = Effect.fn("NativeCua.openCuaAdapter")(function* (endpoint: Endpoint) {
    const controller = new CuaController(desktop(endpoint), { endpointId: endpoint.id });
    yield* Effect.addFinalizer(() => controller.close());
    return controller;
  });
  const capabilities = Effect.fn("NativeCua.capabilities")(function* (endpoint: Endpoint) {
    const adapter = yield* openCuaAdapter(endpoint);
    const result = yield* adapter.probe();
    return {
      cua: result.available,
      cuaAvailable: result.available,
      cuaBackend: result.backend,
      cuaModes: result.modes,
      ...(result.screenResolution ? { screenResolution: result.screenResolution } : {}),
    };
  }, Effect.scoped);
  return { openCuaAdapter, capabilities, desktop };
}
