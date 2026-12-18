import { CuaObservation, type CuaBackend, type CuaAction } from "@t3tools/t3bot-contracts/cua";
import type { EndpointOs } from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { linuxCommand, parseLinuxResult } from "./backends/linux.ts";
import { windowsCommand } from "./backends/windows.ts";
import { macosCommand } from "./backends/macos.ts";
import { redactSecrets } from "./safety.ts";

import { CuaError } from "./errors.ts";
export { CuaError };
export type DesktopOperation =
  | Exclude<CuaAction, { type: "wait" }>
  | { type: "probe" | "foreground" };
export interface DesktopBackend {
  readonly kind: CuaBackend;
  readonly run: (
    action: DesktopOperation,
    privateModeApp?: string,
  ) => Effect.Effect<CuaObservation, CuaError>;
}
export interface NativeCommand {
  readonly shell: "powershell" | "sh";
  readonly command: string;
}
export type ExecuteDesktopCommand = (input: NativeCommand) => Effect.Effect<string, CuaError>;
const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownOption(CuaObservation);
export function parseObservation(raw: unknown): CuaObservation {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new CuaError({ stage: "response" });
  if ("screenshotBase64" in raw) {
    const { screenshotBase64: data, ...rest } = raw;
    if (
      typeof data !== "string" ||
      data.length > 2 * 1024 * 1024 ||
      !(data.startsWith("iVBORw0KGgo") || data.startsWith("/9j/"))
    ) {
      raw = rest;
      if ("screenshotMimeType" in rest) delete rest.screenshotMimeType;
    }
  }
  const result = decode(raw);
  if (result._tag === "None") throw new CuaError({ stage: "response" });
  return result.value;
}
export function sanitizeObservation(value: CuaObservation, app?: string): CuaObservation {
  const clean = (text: string) => redactSecrets(text).slice(0, 1024);
  return {
    ...(value.screenResolution ? { screenResolution: value.screenResolution } : {}),
    ...(value.activeApp ? { activeApp: clean(value.activeApp) } : {}),
    ...(value.activeWindow ? { activeWindow: clean(value.activeWindow) } : {}),
    ...(value.windows
      ? {
          windows: value.windows
            .filter((w) => !app || w.app.toLowerCase() === app.toLowerCase())
            .map((w) => ({ app: clean(w.app), title: clean(w.title) })),
        }
      : {}),
    ...(value.accessibility
      ? { accessibility: redactSecrets(value.accessibility).slice(0, 32768) }
      : {}),
    ...(!app && value.screenshotBase64 && value.screenshotMimeType
      ? { screenshotBase64: value.screenshotBase64, screenshotMimeType: value.screenshotMimeType }
      : {}),
  };
}
export function nativeBackend(os: EndpointOs, execute: ExecuteDesktopCommand): DesktopBackend {
  const build = os === "windows" ? windowsCommand : os === "macos" ? macosCommand : linuxCommand;
  return {
    kind:
      os === "windows" ? "native-windows" : os === "macos" ? "native-macos" : "native-linux-x11",
    run: Effect.fn("NativeCua.run")(function* (action: DesktopOperation, app?: string) {
      const command = yield* Effect.try({
        try: () => build(action, app),
        catch: () => new CuaError({ stage: "invalid-input" }),
      });
      const raw = yield* execute(command);
      return yield* Effect.try({
        try: () => parseObservation(os === "linux" ? parseLinuxResult(raw) : parseJson(raw)),
        catch: () => new CuaError({ stage: "response" }),
      });
    }),
  };
}
