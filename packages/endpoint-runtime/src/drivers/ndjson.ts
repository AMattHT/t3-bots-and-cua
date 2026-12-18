import { EndpointDriverError } from "./types.ts";
export type Message = Record<string, unknown>;
export function isMessage(value: unknown): value is Message {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function lineReader(consume: (message: Message) => void, limit = 512 * 1024) {
  let partial = Buffer.alloc(0);
  let size = 0;
  return (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const bytes = chunk.subarray(start, end < 0 ? chunk.length : end);
      const total = size + bytes.length;
      if (total > limit) throw new EndpointDriverError({ stage: "line-size" });
      if (end < 0 || size > 0) {
        if (total > partial.length) {
          const grown = Buffer.allocUnsafe(
            Math.min(limit, Math.max(total, partial.length * 2, 4096)),
          );
          partial.copy(grown, 0, 0, size);
          partial = grown;
        }
        bytes.copy(partial, size);
        size = total;
        if (end < 0) return;
      }
      const line = (size ? partial : bytes).toString("utf8", 0, total);
      size = 0;
      if (partial.length > 65536) partial = Buffer.alloc(0);
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new EndpointDriverError({ stage: "json" });
      }
      if (!isMessage(value)) throw new EndpointDriverError({ stage: "message" });
      consume(value);
      start = end + 1;
    }
  };
}
