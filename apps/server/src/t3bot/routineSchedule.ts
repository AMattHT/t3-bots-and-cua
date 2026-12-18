import type { BotRoutine } from "@t3tools/t3bot-contracts/index";
import * as DateTime from "effect/DateTime";

const MIN_INTERVAL_MS = 60_000;
const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60;

export function parseIntervalMs(expr: string): number | null {
  const trimmed = expr.trim().toLowerCase();
  if (!trimmed) return null;
  const match =
    /^(?:every\s+)?(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)?$/.exec(
      trimmed,
    );
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2] ?? "m";
  const multiplier =
    unit === "ms"
      ? 1
      : unit.startsWith("s")
        ? 1_000
        : unit.startsWith("h")
          ? 3_600_000
          : unit.startsWith("d")
            ? 86_400_000
            : 60_000;
  return Math.max(MIN_INTERVAL_MS, Math.round(value * multiplier));
}

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangePart, stepPart] = trimmed.split("/");
    if (rangePart === undefined || trimmed.split("/").length > 2) return null;
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) return null;
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [rawStart, rawEnd] = rangePart.split("-");
        start = Number(rawStart);
        end = Number(rawEnd);
      } else {
        start = Number(rangePart);
        end = stepPart === undefined ? start : max;
      }
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < min ||
        end > max ||
        start > end
      ) {
        return null;
      }
    }
    for (let value = start; value <= end; value += step) out.add(value);
  }
  return out.size > 0 ? out : null;
}

export function nextCronMatchMs(expr: string, fromMs: number): number | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const days = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const rawWeekdays = parseCronField(fields[4]!, 0, 7);
  if (!minutes || !hours || !days || !months || !rawWeekdays) return null;
  const weekdays = new Set([...rawWeekdays].map((day) => (day === 7 ? 0 : day)));
  const domWildcard = fields[2] === "*";
  const dowWildcard = fields[4] === "*";

  let candidate = DateTime.makeUnsafe(Math.floor(fromMs / 60_000) * 60_000 + 60_000);
  for (let i = 0; i < MAX_CRON_SEARCH_MINUTES; i += 1) {
    const parts = DateTime.toPartsUtc(candidate);
    if (!months.has(parts.month)) {
      candidate = DateTime.mutate(candidate, (date) => {
        date.setUTCMonth(date.getUTCMonth() + 1, 1);
        date.setUTCHours(0, 0, 0, 0);
      });
      continue;
    }
    const domMatch = days.has(parts.day);
    const dowMatch = weekdays.has(parts.weekDay);
    const dayMatches =
      domWildcard && dowWildcard
        ? true
        : domWildcard
          ? dowMatch
          : dowWildcard
            ? domMatch
            : domMatch || dowMatch;
    if (!dayMatches) {
      candidate = DateTime.mutate(candidate, (date) => {
        date.setUTCDate(date.getUTCDate() + 1);
        date.setUTCHours(0, 0, 0, 0);
      });
      continue;
    }
    if (!hours.has(parts.hour)) {
      candidate = DateTime.mutate(candidate, (date) => {
        date.setUTCHours(date.getUTCHours() + 1, 0, 0, 0);
      });
      continue;
    }
    if (minutes.has(parts.minute)) {
      return DateTime.toEpochMillis(candidate);
    }
    candidate = DateTime.mutate(candidate, (date) => {
      date.setUTCMinutes(date.getUTCMinutes() + 1, 0, 0);
    });
  }
  return null;
}

export function computeNextRoutineRunAt(
  routine: Pick<BotRoutine, "enabled" | "scheduleKind" | "scheduleExpr">,
  fromMs: number,
): string | undefined {
  if (!routine.enabled || routine.scheduleKind === "manual") return undefined;
  if (routine.scheduleKind === "once") {
    const targetMs = Date.parse(routine.scheduleExpr.trim());
    return Number.isFinite(targetMs) && targetMs > fromMs
      ? DateTime.formatIso(DateTime.makeUnsafe(targetMs))
      : undefined;
  }
  if (routine.scheduleKind === "interval") {
    const intervalMs = parseIntervalMs(routine.scheduleExpr);
    return intervalMs === null
      ? undefined
      : DateTime.formatIso(DateTime.makeUnsafe(fromMs + intervalMs));
  }
  const nextMs = nextCronMatchMs(routine.scheduleExpr, fromMs);
  return nextMs === null ? undefined : DateTime.formatIso(DateTime.makeUnsafe(nextMs));
}
