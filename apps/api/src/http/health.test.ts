import { HealthResponseSchema } from "@sangam/shared";
import { describe, expect, it } from "vitest";
import { handler } from "./health";

describe("GET /health Lambda handler", () => {
  it("returns 200 JSON matching HealthResponseSchema with nosniff header", async () => {
    const result = await handler();

    expect(result.statusCode).toBe(200);
    expect(result.headers?.["content-type"]).toBe("application/json");
    expect(result.headers?.["x-content-type-options"]).toBe("nosniff");
    expect(result.headers?.["x-powered-by"]).toBeUndefined();

    const parsed: unknown = JSON.parse(result.body ?? "");
    expect(HealthResponseSchema.parse(parsed)).toEqual({ status: "ok" });
  });
});
