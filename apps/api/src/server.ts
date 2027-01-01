import type { EventEmitter } from "node:events";
import type { Server } from "node:http";
import { pathToFileURL } from "node:url";
import { createApp } from "./app";
import { parseConfig } from "./config";

// shortcut: dev mode builds packages/shared once before watching apps, switch to tsc --watch when shared types change frequently
const SHUTDOWN_TIMEOUT_MS = 10_000;

export function attachGracefulShutdown(
  server: Server,
  exit: (code: number) => void = process.exit,
  target: Pick<EventEmitter, "on"> = process,
): void {
  let shuttingDown = false;

  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    const timer = setTimeout(() => exit(1), SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    server.close(() => {
      clearTimeout(timer);
      exit(0);
    });
  };

  target.on("SIGINT", shutdown);
  target.on("SIGTERM", shutdown);
}

function main(): void {
  let config;
  try {
    config = parseConfig(process.env);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid server configuration";
    console.error(message);
    process.exit(1);
  }

  const server = createApp(config).listen(config.port);
  attachGracefulShutdown(server);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main();
}
