export interface AppConfig {
  nodeEnv: string;
  port: number;
  corsOrigins: string[];
}

const DEFAULT_PORT = 3001;
const DEFAULT_CORS_ORIGIN = "http://localhost:5173";

function parsePort(raw: string | undefined): number {
  if (!raw) return DEFAULT_PORT;
  if (!/^\d+$/.test(raw)) {
    throw new Error("Invalid PORT: expected integer between 1 and 65535");
  }
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new Error("Invalid PORT: expected integer between 1 and 65535");
  }
  return port;
}

function parseCorsOrigins(raw: string | undefined, nodeEnv: string): string[] {
  if (!raw) return [DEFAULT_CORS_ORIGIN];
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    throw new Error("Invalid CORS_ORIGINS: expected at least one origin");
  }

  return entries.map((entry) => {
    if (entry === "*") {
      if (nodeEnv === "production") {
        throw new Error(
          "Invalid CORS origin: wildcard '*' is not allowed in production",
        );
      }
      return "*";
    }

    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(`Invalid CORS origin: "${entry}" is not a valid URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(
        `Invalid CORS origin: "${entry}" must use http or https protocol`,
      );
    }
    return url.origin;
  });
}

export function parseConfig(
  env: Record<string, string | undefined>,
): AppConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  return {
    nodeEnv,
    port: parsePort(env.PORT),
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS, nodeEnv),
  };
}
