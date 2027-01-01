import { describe, expect, it } from "vitest";
import {
  ErrorResponseSchema,
  HealthResponseSchema,
  isHealthResponse,
} from "../src/index";

describe("shared schemas", () => {
  it("validates HealthResponse with Zod", () => {
    expect(HealthResponseSchema.parse({ status: "ok" })).toEqual({
      status: "ok",
    });
    expect(HealthResponseSchema.safeParse({ status: "degraded" }).success).toBe(
      false,
    );
    expect(HealthResponseSchema.safeParse(null).success).toBe(false);
  });

  it("validates ErrorResponse with Zod", () => {
    expect(ErrorResponseSchema.parse({ error: "Not Found" })).toEqual({
      error: "Not Found",
    });
    expect(ErrorResponseSchema.safeParse({ error: 123 }).success).toBe(false);
    expect(ErrorResponseSchema.safeParse({}).success).toBe(false);
  });

  it("implements isHealthResponse via HealthResponseSchema", () => {
    expect(isHealthResponse({ status: "ok" })).toBe(true);
    expect(isHealthResponse({ status: "bad" })).toBe(false);
    expect(isHealthResponse("ok")).toBe(false);
    expect(isHealthResponse(null)).toBe(false);
  });
});
