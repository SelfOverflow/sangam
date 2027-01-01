import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

const SENSITIVE_KEYS = [
  "email",
  "name",
  "ip",
  "sourceIp",
  "authorization",
  "Sec-WebSocket-Protocol",
  "token",
  "sub",
] as const;

function captureLogs(): {
  lines: Record<string, unknown>[];
  stream: Writable;
} {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      callback();
    },
  });
  return { lines, stream };
}

describe("createLogger", () => {
  it("redacts every required sensitive field at top level and one level nested", () => {
    const { lines, stream } = captureLogs();
    const log = createLogger(stream);

    const payload: Record<string, string> = {};
    for (const key of SENSITIVE_KEYS) {
      payload[key] = `sentinel-${key}`;
    }

    log.info({ ...payload, nested: { ...payload }, ok: "visible" }, "check");

    expect(lines).toHaveLength(1);
    const serialized = JSON.stringify(lines[0]);
    for (const key of SENSITIVE_KEYS) {
      expect(serialized).not.toContain(`sentinel-${key}`);
    }
    expect(lines[0]?.ok).toBe("visible");
  });

  it("uses [REDACTED] censor marker", () => {
    const { lines, stream } = captureLogs();
    const log = createLogger(stream);

    log.info({ token: "sentinel-value", event: "health" });

    expect(lines[0]?.token).toBe("[REDACTED]");
    expect(lines[0]?.event).toBe("health");
  });
});
