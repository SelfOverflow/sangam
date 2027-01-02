import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthConfigError,
  AuthError,
  extractBearerToken,
  hashSubToUserId,
  verifyRequestAuth,
} from "./auth";

const UUID_V5_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const originalIssuer = process.env.AUTH0_ISSUER_URL;
const originalAudience = process.env.AUTH0_AUDIENCE;

afterEach(() => {
  if (originalIssuer === undefined) delete process.env.AUTH0_ISSUER_URL;
  else process.env.AUTH0_ISSUER_URL = originalIssuer;

  if (originalAudience === undefined) delete process.env.AUTH0_AUDIENCE;
  else process.env.AUTH0_AUDIENCE = originalAudience;
});

describe("hashSubToUserId", () => {
  it("returns a deterministic UUID v5-shaped ID without leaking raw sub", () => {
    const rawSub = "auth0|sentinel-user-1";
    const first = hashSubToUserId(rawSub);
    const second = hashSubToUserId(rawSub);
    const other = hashSubToUserId("auth0|sentinel-user-2");

    expect(first).toBe(second);
    expect(first).toMatch(UUID_V5_PATTERN);
    expect(first).not.toBe(other);
    expect(first).not.toContain("sentinel");
  });
});

describe("extractBearerToken", () => {
  it("extracts bearer token case-insensitively", () => {
    expect(
      extractBearerToken({ Authorization: "Bearer sentinel.jwt.value" }),
    ).toBe("sentinel.jwt.value");
    expect(extractBearerToken({ authorization: "bearer abc" })).toBe("abc");
  });

  it.each([
    undefined,
    {},
    { authorization: "" },
    { authorization: "Basic abc" },
    { authorization: "Bearer " },
    { authorization: "Bearer two parts" },
  ])("returns null for invalid headers %o", (headers) => {
    expect(extractBearerToken(headers)).toBeNull();
  });
});

describe("verifyRequestAuth", () => {
  it("returns hashed userId for a valid verified token", async () => {
    const verifyToken = vi.fn().mockResolvedValue({ sub: "auth0|user-42" });

    const result = await verifyRequestAuth(
      { headers: { authorization: "Bearer valid.sentinel.jwt" } },
      verifyToken,
    );

    expect(verifyToken).toHaveBeenCalledWith("valid.sentinel.jwt");
    expect(result).toEqual({ userId: hashSubToUserId("auth0|user-42") });
  });

  it("throws AuthError when header is missing or verifier rejects", async () => {
    await expect(
      verifyRequestAuth({ headers: {} }, vi.fn()),
    ).rejects.toBeInstanceOf(AuthError);

    const failing = vi
      .fn()
      .mockRejectedValue(new Error("secret upstream detail"));
    await expect(
      verifyRequestAuth({ headers: { authorization: "Bearer bad" } }, failing),
    ).rejects.toThrow("Unauthorized");
  });

  it("throws AuthError when payload sub is missing or empty", async () => {
    await expect(
      verifyRequestAuth(
        { headers: { authorization: "Bearer ok" } },
        vi.fn().mockResolvedValue({ sub: "" }),
      ),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("throws AuthConfigError when Auth0 env vars are missing", async () => {
    delete process.env.AUTH0_ISSUER_URL;
    delete process.env.AUTH0_AUDIENCE;

    await expect(
      verifyRequestAuth({ headers: { authorization: "Bearer ok" } }),
    ).rejects.toBeInstanceOf(AuthConfigError);
  });
});
