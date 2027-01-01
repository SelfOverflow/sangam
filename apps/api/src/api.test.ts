import { EventEmitter } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, errorHandler } from "./app";
import { parseConfig } from "./config";
import { attachGracefulShutdown } from "./server";

describe("parseConfig", () => {
  it("returns defaults when env vars are unset or empty", () => {
    expect(parseConfig({})).toEqual({
      nodeEnv: "development",
      port: 3001,
      corsOrigins: ["http://localhost:5173"],
    });
    expect(parseConfig({ PORT: "", CORS_ORIGINS: "" })).toEqual({
      nodeEnv: "development",
      port: 3001,
      corsOrigins: ["http://localhost:5173"],
    });
  });

  it("parses valid custom port and multiple origins, normalizing trailing slashes", () => {
    expect(
      parseConfig({
        NODE_ENV: "production",
        PORT: "8080",
        CORS_ORIGINS:
          " https://app.example.com/ , https://admin.example.com , ",
      }),
    ).toEqual({
      nodeEnv: "production",
      port: 8080,
      corsOrigins: ["https://app.example.com", "https://admin.example.com"],
    });
  });

  it.each(["0", "70000", "abc", "3.14", "-1"])(
    "rejects invalid PORT %s",
    (port) => {
      expect(() => parseConfig({ PORT: port })).toThrow(/Invalid PORT/i);
    },
  );

  it("rejects whitespace-only CORS_ORIGINS", () => {
    expect(() => parseConfig({ CORS_ORIGINS: " , , " })).toThrow(
      /CORS_ORIGINS/,
    );
  });

  it("rejects invalid CORS origin URLs and non-http(s) schemes", () => {
    expect(() => parseConfig({ CORS_ORIGINS: "not-a-url" })).toThrow(
      /Invalid CORS origin/i,
    );
    expect(() => parseConfig({ CORS_ORIGINS: "ftp://example.com" })).toThrow(
      /Invalid CORS origin/i,
    );
  });

  it("rejects wildcard origin in production and allows it outside production", () => {
    expect(() =>
      parseConfig({ NODE_ENV: "production", CORS_ORIGINS: "*" }),
    ).toThrow(/wildcard|\*/i);
    expect(
      parseConfig({ NODE_ENV: "development", CORS_ORIGINS: "*" }).corsOrigins,
    ).toEqual(["*"]);
  });
});

async function startTestServer(app: express.Express): Promise<{
  server: Server;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

describe("createApp", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers
        .splice(0)
        .map(
          (server) =>
            new Promise<void>((resolve, reject) =>
              server.close((err) => (err ? reject(err) : resolve())),
            ),
        ),
    );
  });

  it("returns 200 ok on GET /health and disables x-powered-by", async () => {
    const { server, baseUrl } = await startTestServer(
      createApp({
        nodeEnv: "test",
        port: 0,
        corsOrigins: ["http://localhost:5173"],
      }),
    );
    servers.push(server);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-powered-by")).toBeNull();
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("applies CORS allowlist for allowed, disallowed, and missing Origin", async () => {
    const { server, baseUrl } = await startTestServer(
      createApp({
        nodeEnv: "production",
        port: 0,
        corsOrigins: ["https://app.example.com"],
      }),
    );
    servers.push(server);

    const allowed = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://app.example.com" },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "https://app.example.com",
    );

    const disallowed = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();

    const noOrigin = await fetch(`${baseUrl}/health`);
    expect(noOrigin.status).toBe(200);
  });

  it("returns structured JSON 404 without stack trace on unknown routes", async () => {
    const { server, baseUrl } = await startTestServer(
      createApp({
        nodeEnv: "test",
        port: 0,
        corsOrigins: ["http://localhost:5173"],
      }),
    );
    servers.push(server);

    const res = await fetch(`${baseUrl}/does-not-exist`);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Not Found" });
    expect(body).not.toHaveProperty("stack");
  });

  it("returns structured JSON 500 without leaking error details or stack", async () => {
    const app = express();
    app.get("/boom", () => {
      throw new Error("sensitive internal detail");
    });
    app.use(errorHandler);
    const { server, baseUrl } = await startTestServer(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/boom`);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: "Internal Server Error" });
    expect(JSON.stringify(body)).not.toContain("sensitive internal detail");
    expect(body).not.toHaveProperty("stack");
  });
});

describe("attachGracefulShutdown", () => {
  it("closes the server and calls exit(0) once across repeated signals", async () => {
    const { server } = await startTestServer(
      createApp({
        nodeEnv: "test",
        port: 0,
        corsOrigins: ["http://localhost:5173"],
      }),
    );

    const exitCodes: number[] = [];
    const done = new Promise<void>((resolve) => {
      const target = new EventEmitter();
      const exit = vi.fn((code: number) => {
        exitCodes.push(code);
        resolve();
      });
      attachGracefulShutdown(server, exit, target);
      target.emit("SIGTERM");
      target.emit("SIGINT");
    });

    await done;
    expect(exitCodes).toEqual([0]);
    expect(server.listening).toBe(false);
  });
});
