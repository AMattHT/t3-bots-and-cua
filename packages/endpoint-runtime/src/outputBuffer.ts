import type { EndpointExecChunk } from "@t3tools/t3bot-contracts/endpoint";
import * as Effect from "effect/Effect";
import { redactTerminalOutput } from "./policy.ts";
export type OutputSink = (stream: EndpointExecChunk["stream"], data: string) => void;

class ByteTail {
  private readonly bytes: Buffer;
  private end = 0;
  private size = 0;
  truncated = false;
  constructor(capacity: number) {
    this.bytes = Buffer.alloc(capacity);
  }
  append(chunk: Buffer) {
    const capacity = this.bytes.length;
    if (chunk.length + this.size > capacity) this.truncated = true;
    const data = chunk.subarray(Math.max(0, chunk.length - capacity));
    const copied = data.copy(this.bytes, this.end);
    if (copied < data.length) data.copy(this.bytes, 0, copied);
    this.end = (this.end + data.length) % capacity;
    this.size = Math.min(capacity, this.size + data.length);
  }
  get length() {
    return this.size;
  }
  read() {
    const data =
      this.size < this.bytes.length
        ? this.bytes.subarray(0, this.size)
        : Buffer.concat([this.bytes.subarray(this.end), this.bytes.subarray(0, this.end)]);
    let offset = 0;
    while (offset < data.length && (data[offset]! & 192) === 128) offset++;
    return data.toString("utf8", offset);
  }
  clear() {
    this.size = 0;
    this.end = 0;
    this.truncated = false;
  }
}
const batchBytes = 8192;
export class OutputBuffer {
  private readonly tail: ByteTail;
  private readonly pending = { stdout: new ByteTail(batchBytes), stderr: new ByteTail(batchBytes) };
  private readonly emit: OutputSink;
  private throttled = false;
  private dropped = false;
  constructor(emit: OutputSink = () => {}, maxBytes = 256 * 1024) {
    this.emit = emit;
    this.tail = new ByteTail(maxBytes);
  }
  readonly append: OutputSink = (stream, data) => {
    const bytes = Buffer.from(data);
    this.tail.append(bytes);
    this.pending[stream].append(bytes);
    if (!this.throttled && this.pending[stream].length >= batchBytes) {
      this.flush();
      this.throttled = true;
    }
  };
  flush() {
    this.throttled = false;
    for (const stream of ["stdout", "stderr"] as const) {
      const batch = this.pending[stream];
      if (batch.length) {
        this.dropped ||= batch.truncated;
        const data = batch.read();
        batch.clear();
        this.emit(stream, data);
      }
    }
  }
  readonly pump = Effect.fn("OutputBuffer.pump")(() =>
    Effect.sleep(40).pipe(Effect.andThen(Effect.sync(() => this.flush())), Effect.forever),
  );
  get truncated() {
    return this.dropped || this.tail.truncated;
  }
  snapshot() {
    return { outputTail: this.tail.read(), truncated: this.truncated };
  }
}

// Redact complete lines so token fragments split across OS reads never reach subscribers.
export function redactingSink(output: OutputSink, secrets: readonly string[]) {
  const carry = { stdout: "", stderr: "" };
  let truncated = false;
  const skipping = { stdout: false, stderr: false };
  const append: OutputSink = (stream, data) => {
    if (skipping[stream]) {
      const newline = data.indexOf("\n");
      if (newline < 0) return;
      data = data.slice(newline + 1);
      skipping[stream] = false;
    }
    const line = carry[stream] + data;
    const boundary = line.lastIndexOf("\n") + 1;
    if (boundary) output(stream, redactTerminalOutput(line.slice(0, boundary), secrets));
    carry[stream] = line.slice(boundary);
    if (carry[stream].length > 65536) {
      output(stream, "[oversized line omitted]\n");
      carry[stream] = "";
      truncated = true;
      skipping[stream] = true;
    }
  };
  return {
    append,
    get truncated() {
      return truncated;
    },
    finish: () => {
      for (const stream of ["stdout", "stderr"] as const)
        if (carry[stream]) output(stream, redactTerminalOutput(carry[stream], secrets));
    },
  };
}
