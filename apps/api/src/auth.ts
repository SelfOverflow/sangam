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

  let parsedIssuer: URL;
  try {
    parsedIssuer = new URL(issuer);
  } catch {
    throw new AuthConfigError("AUTH0_ISSUER_URL must be a valid https URL");
  }
  if (
    parsedIssuer.protocol !== "https:" ||
    parsedIssuer.username ||
    parsedIssuer.password ||
    issuer.includes("?") ||
    issuer.includes("#") ||
    /(^|\/)\.{1,2}(\/|$)/.test(issuer.slice("https://".length))
  ) {
    throw new AuthConfigError("AUTH0_ISSUER_URL must be a valid https URL");
  }

  const key = JSON.stringify([issuer, audience]);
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

function hasUnsafeSubChars(sub: string): boolean {
  for (let i = 0; i < sub.length; i += 1) {
    const code = sub.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0x200b && code <= 0x200f) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export const JWT_TOKEN_PATTERN = /^[!-~]{1,8192}$/;

export function extractBearerToken(
  headers?: Record<string, string | undefined>,
): string | null {
  if (!headers) return null;
  const matches = Object.entries(headers).filter(
    ([key]) => key.toLowerCase() === "authorization",
  );
  if (matches.length !== 1) return null;

  const value = matches[0]?.[1];
  if (typeof value !== "string" || !value) return null;

  const match = /^ *bearer ([!-~]+) *$/i.exec(value);
  const token = match?.[1];
  return token && JWT_TOKEN_PATTERN.test(token) ? token : null;
}

export async function verifyJwtToken(
  token: string,
  verifyToken?: JwtVerifierFn,
): Promise<{ userId: string }> {
  if (typeof token !== "string" || !JWT_TOKEN_PATTERN.test(token)) {
    throw new AuthError();
  }
  const verifier = verifyToken ?? getDefaultVerifier();

  let payload: { sub?: unknown };
  try {
    payload = await verifier(token);
  } catch {
    throw new AuthError();
  }

  if (
    typeof payload.sub !== "string" ||
    payload.sub.trim().length === 0 ||
    hasUnsafeSubChars(payload.sub)
  ) {
    throw new AuthError();
  }

  return { userId: hashSubToUserId(payload.sub) };
}

export async function verifyRequestAuth(
  event: Pick<APIGatewayProxyEventV2, "headers">,
  verifyToken?: JwtVerifierFn,
): Promise<{ userId: string }> {
  const token = extractBearerToken(event.headers);
  if (!token) throw new AuthError();
  return verifyJwtToken(token, verifyToken);
}
