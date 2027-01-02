---
status: approved
---
# Technical Spec: Auth, lambdas and loggers

## Target Files

- .gitignore
- apps/api/package.json
- apps/api/src/auth.ts
- apps/api/src/auth.test.ts
- apps/api/src/db.ts
- apps/api/src/http/createChannel.ts
- apps/api/src/http/createChannel.test.ts
- apps/api/src/http/getChannelState.ts
- apps/api/src/http/getChannelState.test.ts
- apps/api/src/http/createInvite.ts
- apps/api/src/http/createInvite.test.ts
- apps/api/src/http/revokeInvite.ts
- apps/api/src/http/revokeInvite.test.ts
- infra/main.tf
- infra/variables.tf
- infra/http_api.tf
- infra/outputs.tf
- infra/.terraform.lock.hcl

## Architecture Overview

This milestone keeps `apps/api/src/logger.ts`, `apps/api/src/logger.test.ts`, and `apps/api/src/http/health.ts` unchanged.
It adds stateless Auth0 RS256 JWT verification (`aws-jwt-verify`) with deterministic `SHA-256(sub)` UUID derivation, a shared DynamoDB DocumentClient module, 4 authenticated HTTP API v2 Lambda handlers under `apps/api/src/http/`, and `infra/http_api.tf` wiring all 5 `nodejs24.x` ARM64 Lambdas behind an API Gateway HTTP API with throttling (`20 req/s`, burst `50`) and 7-day CloudWatch log retention.

## Module Contracts

### `apps/api/package.json`

- Add `dependencies`: `aws-jwt-verify`, `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`.
- Add `devDependencies`: `aws-sdk-client-mock`.
- Update `build`:
  `esbuild src/http/health.ts src/http/createChannel.ts src/http/getChannelState.ts src/http/createInvite.ts src/http/revokeInvite.ts --bundle --platform=node --target=node24 --format=cjs --out-extension:.js=.cjs --outdir=dist/http`
  (Explicit entrypoints ensure `*.test.ts` files are never bundled.)

### `apps/api/src/auth.ts`

```ts
export class AuthError extends Error { readonly statusCode = 401; }
export class AuthConfigError extends Error { readonly statusCode = 500; }

export function hashSubToUserId(sub: string): string;
export function extractBearerToken(
  headers?: Record<string, string | undefined>,
): string | null;
export async function verifyRequestAuth(
  event: Pick<APIGatewayProxyEventV2, "headers">,
  verifyToken?: (token: string) => Promise<{ sub?: unknown }>,
): Promise<{ userId: string }>;
```

Rules:
- `hashSubToUserId(sub)`: SHA-256 hex digest of `sub` formatted as `8-4-4-4-12` UUID with version nibble `5` and RFC variant nibble (`8`–`b`). Never returns or logs raw `sub`.
- `extractBearerToken`: case-insensitive lookup of `authorization`; requires exact `Bearer <token>` format with non-empty token containing no whitespace.
- Default verifier: reads `AUTH0_ISSUER_URL` and `AUTH0_AUDIENCE` lazily from `process.env`. Throws `AuthConfigError` if either is missing/blank. Builds `JwtRsaVerifier.create({ issuer, audience, jwksUri })` where `jwksUri` is `${issuer.replace(/\/+$/, "")}/.well-known/jwks.json`.
- Rejects missing/malformed header, verifier errors, or non-string/empty `payload.sub` by throwing `AuthError("Unauthorized")`. Never include token fragments or upstream error details in the thrown message.

### `apps/api/src/db.ts`

- Exports `TABLE_NAME = process.env.TABLE_NAME ?? "SangamTable"`.
- Exports `ddb`: `DynamoDBDocumentClient.from(new DynamoDBClient(endpoint ? { endpoint } : {}))` reading optional `process.env.DYNAMODB_ENDPOINT`.
- Exports `jsonResponse(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2` setting `content-type: application/json` and `x-content-type-options: nosniff`.
- Exports `handleError(err: unknown, route: string): APIGatewayProxyStructuredResultV2`:
  - `AuthError` -> `jsonResponse(401, { error: "Unauthorized" })`.
  - Any other error -> logs `{ route, errorName }` via `logger.error` (never raw `event`, `headers`, `body`, or tokens) and returns `jsonResponse(500, { error: "Internal Server Error" })`.

### HTTP Lambda Handlers (`apps/api/src/http/`)

All 4 handlers use extensionless relative imports (`../auth`, `../db`, `../logger`) and `@sangam/shared` schemas.

1. **`createChannel.ts` (`POST /channels`)**:
   - Calls `verifyRequestAuth(event)`.
   - Parses `event.body` JSON and validates with `CreateChannelRequestSchema` (`400` `{ error: "Bad Request" }` on failure).
   - Generates `channelId = randomUUID()` and `updatedAtMs = Date.now()`.
   - Writes `PutCommand` to `TABLE_NAME` with `PK: "CHAN#<channelId>"`, `SK: "META"`, `creatorId: userId`, `title`, `hostOnly`, `permanentChat`, `videoId: null`, `state: "PAUSED"`, `positionSec: 0`, `updatedAtMs`, and `ConditionExpression: "attribute_not_exists(PK)"`.
   - Returns `201` with the channel metadata object (`ChannelMeta`).

2. **`getChannelState.ts` (`GET /channels/{id}/state`)**:
   - Calls `verifyRequestAuth(event)`.
   - Validates `event.pathParameters?.id` with `IdSchema` (`400` on failure).
   - `GetCommand` `PK: "CHAN#<id>"`, `SK: "META"` (`404` `{ error: "Not Found" }` if missing).
   - `QueryCommand` with `KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)"` (`:prefix = "QUEUE#"`).
   - Computes `currentPosition` with `computePlaybackPosition` from `@sangam/shared`, sorts queue items by numeric `position` ascending, validates output via `ChannelStateResponseSchema.parse(...)`, and returns `200`.

3. **`createInvite.ts` (`POST /channels/{id}/invites`)**:
   - Calls `verifyRequestAuth(event)`.
   - Validates `event.pathParameters?.id` with `IdSchema` (`400` on failure).
   - `GetCommand` `PK: "CHAN#<id>"`, `SK: "META"` (`404` if missing).
   - If `channel.creatorId !== userId`, returns `403` `{ error: "Forbidden" }`.
   - Generates `inviteToken = randomBytes(32).toString("base64url")`, computes `tokenHash = createHash("sha256").update(inviteToken).digest("hex")`, sets `expiresAt = Math.floor(Date.now() / 1000) + 604800` (7 days).
   - `PutCommand` stores **only** `PK: "INVITE#<tokenHash>"`, `SK: "META"`, `channelId`, `isActive: true`, `expiresAt`. Never stores or logs plaintext `inviteToken`.
   - Returns `201` validated against `CreateInviteResponseSchema` (`{ inviteToken, expiresAt }`).

4. **`revokeInvite.ts` (`DELETE /invites/{hash}`)**:
   - Calls `verifyRequestAuth(event)`.
   - Validates `{ hash: event.pathParameters?.hash }` with `InviteParamsSchema` (`400` on failure).
   - `GetCommand` `PK: "INVITE#<hash>"`, `SK: "META"` (`404` if missing).
   - `GetCommand` `PK: "CHAN#<invite.channelId>"`, `SK: "META"` (`404` if missing).
   - If `channel.creatorId !== userId`, returns `403` `{ error: "Forbidden" }`.
   - `UpdateCommand` sets `isActive = false` idempotently (`UpdateExpression: "SET isActive = :inactive"`).
   - Returns `200` `{ revoked: true }`.

## Terraform Contracts

### `.gitignore`

Append `infra/.build/` (generated zip artifacts from `data.archive_file`).

### `infra/main.tf`

- Add `hashicorp/archive` (`version = ">= 2.4, < 3.0"`) under `required_providers`.
- Add `apigatewayv2`, `iam`, `lambda`, and `logs` to the static `endpoints` block using `var.use_local_endpoint ? var.local_endpoint_url : null`.

### `infra/variables.tf`

Add:
- `auth0_issuer_url` (`string`, required, validated `^https://[^\s]+$`).
- `auth0_audience` (`string`, required, validated non-empty).
- `extra_cors_origins` (`list(string)`, default `[]`, validated `^https?://[^\s;]+$`).

### `infra/http_api.tf`

Uses `for_each` over `locals.http_handlers`:
- `health = "GET /health"`
- `createChannel = "POST /channels"`
- `getChannelState = "GET /channels/{id}/state"`
- `createInvite = "POST /channels/{id}/invites"`
- `revokeInvite = "DELETE /invites/{hash}"`

Resources:
- `aws_iam_role.lambda_exec` (trust policy: `lambda.amazonaws.com`).
- `aws_iam_role_policy.lambda_logs`: `logs:CreateLogStream` and `logs:PutLogEvents` scoped to the 5 log group ARNs (`:*`).
- `aws_iam_role_policy.lambda_dynamodb`: `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:Query`, `dynamodb:UpdateItem` scoped strictly to `aws_dynamodb_table.main.arn`.
- `aws_cloudwatch_log_group.http` (`for_each`, `name = "/aws/lambda/${var.project_name}-${var.environment}-${each.key}"`, `retention_in_days = 7`).
- `data.archive_file.http` (`for_each`, inline `source { content = file("${path.module}/../apps/api/dist/http/${each.key}.cjs"), filename = "index.js" }`, `output_path = "${path.module}/.build/${each.key}.zip"`).
- `aws_lambda_function.http` (`for_each`, `runtime = "nodejs24.x"`, `architectures = ["arm64"]`, `handler = "index.handler"`, `memory_size = 256`, `timeout = 10`, env vars `TABLE_NAME`, `AUTH0_ISSUER_URL`, `AUTH0_AUDIENCE`, `LOG_LEVEL = "info"`).
- `aws_apigatewayv2_api.http` (`protocol_type = "HTTP"`, `cors_configuration` allowing `https://${aws_cloudfront_distribution.web.domain_name}` + `var.extra_cors_origins`, methods `GET`, `POST`, `DELETE`, `OPTIONS`, headers `authorization`, `content-type`).
- `aws_apigatewayv2_stage.default` (`name = "$default"`, `auto_deploy = true`, `default_route_settings` `throttling_rate_limit = 20`, `throttling_burst_limit = 50`).
- `aws_apigatewayv2_integration.http` (`AWS_PROXY`, `payload_format_version = "2.0"`), `aws_apigatewayv2_route.http`, and `aws_lambda_permission.http`.

### `infra/outputs.tf`

Add `http_api_id` and `http_api_endpoint`.

## Zero-PII and Security Rules

- Keep `apps/api/src/logger.ts` unchanged; never call `console.log(event)` or log `authorization`, raw JWTs, `inviteToken`, `sub`, `email`, or `sourceIp`.
- Store only `SHA-256` hex hashes of invite tokens; never persist plaintext tokens.
- Never expose or store raw Auth0 `sub`; map exclusively via `hashSubToUserId(sub)`.
- All responses include `content-type: application/json` and `x-content-type-options: nosniff`.
- IAM grants only `GetItem`, `PutItem`, `Query`, and `UpdateItem` on `aws_dynamodb_table.main.arn` (no `Scan`, no `DeleteItem`, no wildcard resource).
- `auth0_issuer_url` and `auth0_audience` are passed via variables (no hardcoded tenant values).

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| Logger PII redaction (AC-1) | Existing `apps/api/src/logger.test.ts` | Passes unchanged |
| JWT verification & `sub` hash (FR-1, FM-1, FM-6, AC-2) | `apps/api/src/auth.test.ts` | Deterministic UUID from `SHA-256(sub)`, unique per `sub`, `AuthError` on missing/bad token, `AuthConfigError` on missing env |
| `POST /channels` (FR-2, AC-3) | `apps/api/src/http/createChannel.test.ts` (`aws-sdk-client-mock`) | Writes `CHAN#<id> | META` with `hostOnly` and `permanentChat`, returns `201`; rejects `401` and `400` (including extra PII keys) |
| `GET /channels/:id/state` (FR-3, AC-4) | `apps/api/src/http/getChannelState.test.ts` (`aws-sdk-client-mock`) | Returns channel, sorted queue, and `currentPosition`; returns `401`, `400`, `404` |
| `POST /channels/:id/invites` (FR-4, AC-5) | `apps/api/src/http/createInvite.test.ts` (`aws-sdk-client-mock`) | Stores only SHA-256 hash in `INVITE#<hash> | META` with 7-day `expiresAt`; returns `201`, `403` non-host, `404` missing channel |
| `DELETE /invites/:hash` (FR-5, FM-7, AC-6) | `apps/api/src/http/revokeInvite.test.ts` (`aws-sdk-client-mock`) | Blocks non-host (`403`), marks `isActive = false` idempotently (`200`), returns `404` when missing |
| Root checks & bundles (AC-7) | `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` | All exit `0`; `dist/http/*.cjs` contains all 5 handlers |
| Terraform checks (FR-6, AC-8) | `terraform -chdir=infra fmt -check && terraform -chdir=infra init -backend=false && terraform -chdir=infra validate` | All exit `0` |

## Notes

- **Terraform `archive_file` precondition**: `infra/http_api.tf` reads `apps/api/dist/http/*.cjs`, so run `npm run build --workspace=@sangam/api` before `terraform validate` / `apply`.
- **`hashicorp/archive` download**: `terraform init -backend=false` will need network access to `registry.terraform.io` once to add `hashicorp/archive` to `infra/.terraform.lock.hcl`.
- **Minimal diff**: Plan milestones in `plan.md` at most 2 files per milestone.
