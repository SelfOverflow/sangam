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
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    Buffer.isBuffer(value) ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return value;
  }
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, seen));
    }

    const out: Record<string, unknown> = {};
    if (value instanceof Error) {
      out.name = value.name;
      out.message = value.message;
      if (value.stack !== undefined) out.stack = value.stack;
    }
    for (const [key, entry] of Object.entries(value)) {
      out[key] = REDACT_KEYS.has(key.toLowerCase())
        ? "[REDACTED]"
        : redactValue(entry, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function wrapChild<CustomLevels extends string = never>(
  target: Logger<CustomLevels>,
): Logger<CustomLevels> {
  const origChild = target.child.bind(target);
  const wrapped = <ChildCustomLevels extends string = never>(
    bindings: Record<string, unknown>,
    childOptions?: Parameters<Logger<CustomLevels>["child"]>[1],
  ) =>
    wrapChild(
      origChild<ChildCustomLevels>(
        redactValue(bindings, new WeakSet()) as Record<string, unknown>,
        childOptions as Parameters<typeof origChild<ChildCustomLevels>>[1],
      ),
    );
  target.child = wrapped as Logger<CustomLevels>["child"];
  return target;
}

export function createLogger(destination?: DestinationStream): Logger {
  const options = {
    level: process.env.LOG_LEVEL ?? "info",
    formatters: {
      bindings(bindings: Record<string, unknown>) {
        return redactValue(bindings, new WeakSet()) as Record<string, unknown>;
      },
      log(obj: Record<string, unknown>) {
        return redactValue(obj, new WeakSet()) as Record<string, unknown>;
      },
    },
  };
  return wrapChild(destination ? pino(options, destination) : pino(options));
}

export const logger = createLogger();
