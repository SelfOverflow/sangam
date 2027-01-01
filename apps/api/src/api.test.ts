import { describe, expect, it } from "vitest";
import { parseConfig } from "./config";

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
