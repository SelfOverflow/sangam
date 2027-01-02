import pino, { type DestinationStream, type Logger } from "pino";

const REDACT_KEYS = new Set([
  "email",
  "name",
  "ip",
  "sourceip",
  "authorization",
  "sec-websocket-protocol",
  "token",
  "invitetoken",
  "sub",
]);

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto !== Object.prototype && proto !== null) return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = REDACT_KEYS.has(key.toLowerCase())
      ? "[REDACTED]"
      : redactValue(entry, seen);
  }
  return out;
}

export function createLogger(destination?: DestinationStream): Logger {
  const options = {
    level: process.env.LOG_LEVEL ?? "info",
    formatters: {
      log(obj: Record<string, unknown>) {
        return redactValue(obj, new WeakSet()) as Record<string, unknown>;
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger = createLogger();
