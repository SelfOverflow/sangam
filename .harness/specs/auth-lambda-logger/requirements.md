---
status: approved
---
# Requirements: Auth, HTTP Lambda handlers, and API Gateway

## Context

This milestone builds Auth0 JWT verification, deterministic `sub`-to-UUID hashing, the 4 authenticated HTTP Lambda handlers, and their API Gateway HTTP API + Lambda + CloudWatch Terraform configuration as defined in [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
The existing `apps/api/src/logger.ts` (`pino` redacting all 8 required keys), `apps/api/src/logger.test.ts`, and `apps/api/src/http/health.ts` already exist and stay unchanged.
Shared domain logic and strict Zod v4 schemas already live in `@sangam/shared`.

## Actors

- **Authenticated user (`HOST` / member)**: Sends requests with `Authorization: Bearer <jwt>` issued by Auth0.
- **Anonymous caller**: Can call `GET /health` only; receives HTTP `401` on all other routes.
- **API Gateway HTTP API**: Terminates HTTPS, enforces CORS and default-stage throttling (`20 req/s`, burst `50`), and invokes `nodejs24.x` ARM64 Lambda handlers.

## In Scope

1. Install `aws-jwt-verify`, `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, and devDependency `aws-sdk-client-mock` in `apps/api/package.json`.
2. `apps/api/src/auth.ts`:
   - Verify Auth0 RS256 JWTs from `Authorization: Bearer <token>` using `aws-jwt-verify` (`JwtRsaVerifier`).
   - Derive a deterministic UUID-shaped `userId` from `SHA-256(sub)` (stateless; no extra DynamoDB user row).
3. Shared DynamoDB document client helper (`apps/api/src/db.ts`) supporting optional `DYNAMODB_ENDPOINT` for Floci/local testing and defaulting to `TABLE_NAME ?? "SangamTable"`.
4. Four async Lambda HTTP API v2 handlers under `apps/api/src/http/` (matching existing `apps/api/src/http/health.ts`):
   - `createChannel.ts` (`POST /channels`)
   - `getChannelState.ts` (`GET /channels/:id/state`)
   - `createInvite.ts` (`POST /channels/:id/invites`)
   - `revokeInvite.ts` (`DELETE /invites/:hash`)
5. Generalize `apps/api/package.json` `build` script to bundle every `src/http/*.ts` handler (excluding `*.test.ts`) to `dist/http/*.cjs` targeting `node24`.
6. Vitest + `aws-sdk-client-mock` unit tests covering `auth.ts` and all 4 HTTP handlers.
7. `infra/http_api.tf` (plus small variable/output updates in `infra/variables.tf`, `infra/outputs.tf`, and `infra/main.tf` if `hashicorp/archive` is added):
   - API Gateway HTTP API with CORS allowlist (CloudFront origin + optional `extra_cors_origins`) and default stage throttling (`20 req/s` rate limit, `50` burst).
   - 5 `nodejs24.x` ARM64 Lambda functions (`health`, `createChannel`, `getChannelState`, `createInvite`, `revokeInvite`).
   - 7-day CloudWatch log retention for every Lambda log group.
   - Least-privilege IAM role scoped strictly to `SangamTable` ARN (`dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:Query`, `dynamodb:UpdateItem`).
   - Note: `infra/storage_cdn.tf` stays unchanged unless wiring CSP `connect-src` via `extra_connect_origins` later.

## Out of Scope

- Modifying `apps/api/src/logger.ts` or `apps/api/src/logger.test.ts` (keep as-is per interview decision).
- Moving `apps/api/src/http/health.ts` to `apps/api/src/handlers/http/`.
- WebSocket routes (`$connect`, `$disconnect`, `sync`, `chat`) and `ApiGatewayManagementApi`.
- Extra DynamoDB `USER#<subHash>` lookup rows (stateless deterministic UUID is used instead).
- Per-user rate limiting table entries (`RATE#`) on HTTP routes (later milestone with WebSockets; HTTP relies on API Gateway throttling here).
- Frontend UI changes (`apps/web`).

## Functional Requirements

- **FR-1 (JWT auth & `sub` hashing)**: Read Auth0 `AUTH0_ISSUER_URL` and `AUTH0_AUDIENCE` from env. Extract bearer token from case-insensitive `authorization` header. Reject missing, malformed, or invalid/expired tokens with HTTP `401` `{ error: "Unauthorized" }`. Map verified `sub` to a deterministic UUID-shaped `userId` via `SHA-256(sub)` so raw `sub` never leaves `auth.ts`.
- **FR-2 (`POST /channels`)**: Require valid JWT. Validate JSON body with `CreateChannelRequestSchema`. Generate random `channelId` (`crypto.randomUUID()`). Write `PK: "CHAN#<channelId>"`, `SK: "META"` with `creatorId: userId`, `title`, `hostOnly`, `permanentChat`, `videoId: null`, `state: "PAUSED"`, `positionSec: 0`, `updatedAtMs`. Return HTTP `201` with channel metadata.
- **FR-3 (`GET /channels/:id/state`)**: Require valid JWT. Validate `:id` with `IdSchema`. Read `CHAN#<id> | META` (return `404` if missing) and query queue items with `PK = CHAN#<id>` and `SK begins_with "QUEUE#"`. Compute `currentPosition` with `computePlaybackPosition` from `@sangam/shared`. Return HTTP `200` validated against `ChannelStateResponseSchema`.
- **FR-4 (`POST /channels/:id/invites`)**: Require valid JWT. Validate `:id` with `IdSchema`. Load `CHAN#<id> | META` (`404` if missing) and verify `creatorId === userId` (`403` if not `HOST`). Generate cryptographically random token (`crypto.randomBytes(32).toString("base64url")`), compute SHA-256 hex `tokenHash`, and store **only** `PK: "INVITE#<tokenHash>"`, `SK: "META"`, `channelId`, `isActive: true`, `expiresAt` (`nowSec + 604800`, 7 days). Return HTTP `201` `{ inviteToken, expiresAt }`.
- **FR-5 (`DELETE /invites/:hash`)**: Require valid JWT. Validate `:hash` with `InviteParamsSchema`. Load `INVITE#<hash> | META` (`404` if missing), load its channel `CHAN#<channelId> | META` (`404` if missing), and verify `creatorId === userId` (`403` if not `HOST`). Update `isActive = false` idempotently. Return HTTP `200` `{ revoked: true }`.
- **FR-6 (Infrastructure)**: Provision API Gateway HTTP API v2 with default stage throttling (`20 req/s`, burst `50`), CORS allowlist (`https://<cloudfront_domain>` + `var.extra_cors_origins`), `nodejs24.x` ARM64 Lambdas, 7-day CloudWatch log retention, and least-privilege DynamoDB IAM policy scoped to `SangamTable` ARN.

## Failure Modes and Edge Cases

- **FM-1 (Missing/invalid auth header or JWT)**: Return HTTP `401` `{ error: "Unauthorized" }`; never leak token fragments, issuer errors, or raw `sub`.
- **FM-2 (Invalid JSON or Zod failure)**: Return HTTP `400` `{ error: "Bad Request" }` on malformed JSON, invalid `:id`/`:hash`, or schema failure (never reflect raw input or unexpected PII fields).
- **FM-3 (Missing channel or invite)**: Return HTTP `404` `{ error: "Not Found" }`.
- **FM-4 (Non-host invite create/revoke)**: Return HTTP `403` `{ error: "Forbidden" }` when `channel.creatorId !== userId`.
- **FM-5 (Unexpected DynamoDB/runtime errors)**: Log a safe non-PII error message via `logger.error` (never raw `event` or `headers`) and return HTTP `500` `{ error: "Internal Server Error" }`.
- **FM-6 (Missing Auth0 config at runtime)**: Fail closed (`500` or startup throw) if `AUTH0_ISSUER_URL` or `AUTH0_AUDIENCE` is unset.
- **FM-7 (Expired invite / duplicate revoke)**: `DELETE /invites/:hash` is idempotent (`isActive = false` succeeds with `200` if already inactive).

## Security and PII Boundaries

- Keep existing `apps/api/src/logger.ts` unchanged; never call `console.log(event)` or log `authorization`, raw JWTs, `inviteToken`, `sub`, `email`, or `sourceIp`.
- Never store plaintext `inviteToken` in DynamoDB — store only `SHA-256` hex hash under `INVITE#<hash> | META`.
- Never expose raw Auth0 `sub` in API responses or database items; store only deterministic UUID derived from `SHA-256(sub)`.
- All JSON responses include `content-type: application/json` and `x-content-type-options: nosniff`.
- IAM role grants only `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:Query`, and `dynamodb:UpdateItem` on `aws_dynamodb_table.main.arn` (no `Scan`, no `DeleteItem`, no wildcard resource).
- `auth0_issuer_url` and `auth0_audience` are passed via Terraform variables (no hardcoded tenant secrets).

## Acceptance Criteria

1. Existing `apps/api/src/logger.test.ts` continues to pass unchanged, proving sentinel emails, IPs, and tokens never appear in serialized log output.
2. `apps/api/src/auth.test.ts` verifies valid JWT returns deterministic UUID from `SHA-256(sub)`, different `sub` values produce different UUIDs, and missing/invalid/expired tokens are rejected.
3. `apps/api/src/http/createChannel.test.ts` proves `createChannel` writes `CHAN#<id> | META` with `hostOnly` and `permanentChat` flags and returns `201`, and rejects `401` (unauth) and `400` (invalid body/PII field).
4. `apps/api/src/http/getChannelState.test.ts` proves `getChannelState` returns channel metadata, ordered queue items, and server-computed `currentPosition`, plus `401`/`400`/`404`.
5. `apps/api/src/http/createInvite.test.ts` proves `createInvite` generates a random token, stores only its SHA-256 hash in `INVITE#<hash> | META` with 7-day `expiresAt`, returns `201`, and returns `403` for non-hosts and `404` for missing channels.
6. `apps/api/src/http/revokeInvite.test.ts` proves `revokeInvite` blocks non-hosts (`403`), marks `isActive = false` idempotently for the host (`200`), and returns `404` when invite or channel is missing.
7. `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` all exit `0`.
8. `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` exit `0`.
