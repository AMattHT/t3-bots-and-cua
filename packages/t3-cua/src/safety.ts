import type { CuaAction } from "@t3tools/t3bot-contracts/cua";
import * as HostProcess from "@t3tools/shared/HostProcess";

const mask = "[redacted]";
const sensitive = /(?:^|[_-])(?:api[_-]?key|token|secret|password|authorization|access[_-]?key)$/i;
export function environmentSecrets(env: NodeJS.ProcessEnv) {
  return Object.entries(env)
    .flatMap(([key, value]) =>
      sensitive.test(key) && value && value.trim().length >= 8 ? [value.trim()] : [],
    )
    .sort((a, b) => b.length - a.length);
}

const known = environmentSecrets(HostProcess.Environment.defaultValue());
export function redactSecrets(text: string, extraSecrets: readonly string[] = []) {
  let result = text;
  for (const value of extraSecrets.length
    ? [...known, ...extraSecrets].sort((a, b) => b.length - a.length)
    : known) {
    if (value) result = result.replaceAll(value, mask);
  }
  return result
    .replace(/(:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[redacted]@")
    .replace(/(\bbearer[ \t]+)[^\s"',;}]+/gi, "$1[redacted]")
    .replace(/\bsk-[\w-]+/g, mask)
    .replace(
      /((?:api[_-]?key|token|secret|password)["']?[ \t]*[=:][ \t]*)(["'])([^\r\n"']*)\2/gi,
      "$1$2[redacted]$2",
    )
    .replace(
      /((?:^|[^a-z0-9])(?:[\w-]{1,64}[_-])?(?:api[_-]?key|token|secret|password)["']?[ \t]*[=:][ \t]*["']?)[^\s"',;&}]+/gi,
      "$1[redacted]",
    );
}

export function redactTree(value: unknown, extraSecrets: readonly string[] = []): unknown {
  if (typeof value === "string") return redactSecrets(value, extraSecrets);
  if (Array.isArray(value)) return value.map((item: unknown) => redactTree(item, extraSecrets));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key === "screenshotBase64") return [key, item];
      return [key, sensitive.test(key) ? mask : redactTree(item, extraSecrets)];
    }),
  );
}

function riskWords(text: string) {
  const reasons = Array.from(
    new Set(
      text
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replaceAll("_", " ")
        .toLowerCase()
        .match(
          /\b(?:send|delet(?:e|ing)|remov(?:e|ing)|pay|buy|purchas(?:e|ing)|submit|post|publish|transfer|password|secret|token|shutdown|format|wipe)(?:s|ing|ted|red)?\b/g,
        ) ?? [],
    ),
  );
  return reasons;
}

export function isPassive(action: CuaAction) {
  return action.type === "observe" || action.type === "list_apps" || action.type === "wait";
}
export function classifyCuaActionRisk(title: string, action: CuaAction) {
  const reasons = riskWords(title + " " + (action.type === "type" ? action.text : ""));
  if (action.type === "type" && redactSecrets(action.text) !== action.text)
    reasons.push("credential input");
  if (action.type === "keypress") {
    const keys = action.keys.map((k) => k.toLowerCase());
    const modifier = keys.some((k) =>
      ["control", "ctrl", "meta", "command", "super", "cmd"].includes(k),
    );
    if (
      keys.some((k) => ["delete", "del", "return", "enter"].includes(k)) ||
      (modifier && keys.some((k) => ["w", "q", "x", "v"].includes(k))) ||
      (keys.includes("alt") && keys.includes("f4"))
    )
      reasons.push("sensitive shortcut");
  }
  if (action.type === "click" && (action.button === "right" || action.clicks === 2))
    reasons.push("context menu or double-click");
  return { risky: reasons.length > 0, reasons };
}
