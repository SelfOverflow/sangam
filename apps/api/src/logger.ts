import pino, { type DestinationStream, type Logger } from "pino";

const REDACT_KEYS = [
  "email",
  "name",
  "ip",
  "sourceIp",
  "authorization",
  "Sec-WebSocket-Protocol",
  "token",
  "sub",
] as const;

// shortcut: redacts top-level and 1-level nested keys; add deeper paths or recursive serializer if logs nest sensitive fields deeper
const REDACT_PATHS = REDACT_KEYS.flatMap((key) =>
  key.includes("-") ? [`["${key}"]`, `*["${key}"]`] : [key, `*.${key}`],
);

export function createLogger(destination?: DestinationStream): Logger {
  const options = {
    level: process.env.LOG_LEVEL ?? "info",
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger = createLogger();
