import { createHash } from "node:crypto";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { JwtVerifier } from "aws-jwt-verify";

export class AuthError extends Error {
  readonly statusCode = 401;

  constructor(message = "Unauthorized") {
    super(message);
    this.name = "AuthError";
  }
}

export class AuthConfigError extends Error {
  readonly statusCode = 500;

  constructor(message = "Auth configuration missing") {
    super(message);
    this.name = "AuthConfigError";
  }
}

type JwtVerifierFn = (token: string) => Promise<{ sub?: unknown }>;

let cachedVerifierKey: string | null = null;
let cachedVerifier: JwtVerifierFn | null = null;

function getDefaultVerifier(): JwtVerifierFn {
  const issuer = process.env.AUTH0_ISSUER_URL?.trim();
  const audience = process.env.AUTH0_AUDIENCE?.trim();
  if (!issuer || !audience) {
    throw new AuthConfigError("AUTH0_ISSUER_URL and AUTH0_AUDIENCE required");
  }

  const key = `${issuer}|${audience}`;
  if (cachedVerifier && cachedVerifierKey === key) return cachedVerifier;

  const jwksUri = `${issuer.replace(/\/+$/, "")}/.well-known/jwks.json`;
  const verifier = JwtVerifier.create({ issuer, audience, jwksUri });
  cachedVerifierKey = key;
  cachedVerifier = (token: string) => verifier.verify(token);
  return cachedVerifier;
}

export function hashSubToUserId(sub: string): string {
  const bytes = createHash("sha256").update(sub).digest().subarray(0, 16);
  const b6 = bytes[6] ?? 0;
  const b8 = bytes[8] ?? 0;
  bytes[6] = (b6 & 0x0f) | 0x50;
  bytes[8] = (b8 & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function extractBearerToken(
  headers?: Record<string, string | undefined>,
): string | null {
  if (!headers) return null;
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === "authorization",
  );
  const value = entry?.[1];
  if (!value) return null;

  const match = /^bearer\s+(\S+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}

export async function verifyRequestAuth(
  event: Pick<APIGatewayProxyEventV2, "headers">,
  verifyToken?: JwtVerifierFn,
): Promise<{ userId: string }> {
  const token = extractBearerToken(event.headers);
  if (!token) throw new AuthError();

  const verifier = verifyToken ?? getDefaultVerifier();

  let payload: { sub?: unknown };
  try {
    payload = await verifier(token);
  } catch {
    throw new AuthError();
  }

  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new AuthError();
  }

  return { userId: hashSubToUserId(payload.sub) };
}
