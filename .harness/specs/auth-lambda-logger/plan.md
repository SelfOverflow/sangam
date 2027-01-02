---
status: approved
---
# Implementation Plan: Auth, lambdas and loggers

## Rules for Every Milestone

- Modify at most 2 files per milestone (excluding exempted `package-lock.json` and generated `infra/.terraform.lock.hcl`) so every commit stays inside `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Commit each milestone separately before starting the next.
- Keep `apps/api/src/logger.ts`, `apps/api/src/logger.test.ts`, and `apps/api/src/http/health.ts` unchanged.
- Start with Red: run a failing test (logic milestones) or failing check (config/infra milestones).
- Active checks after every milestone:
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check`
  - From Milestone 9 onward: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate`
  - Always: `git status -s` shows no `.env*`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, `infra/.build/`, secrets, or real emails.

## Milestones

### Milestone 1: API dependencies and build-artifact ignore rule

**Files (2 + exempt lockfile):** `apps/api/package.json`, `.gitignore`, `package-lock.json`

- **Red**: Confirm `apps/api/package.json` lacks `aws-jwt-verify` / `@aws-sdk/client-dynamodb` / `@aws-sdk/lib-dynamodb` / `aws-sdk-client-mock` and `.gitignore` lacks `infra/.build/`.
- **Green**:
  - Add `aws-jwt-verify`, `@aws-sdk/client-dynamodb`, and `@aws-sdk/lib-dynamodb` to `dependencies`, and `aws-sdk-client-mock` to `devDependencies` in `apps/api/package.json` (keep `build` pointing to `health.ts` until Milestone 8 so all builds stay green).
  - Append `infra/.build/` to `.gitignore`.
  - Run `npm install`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 2: Auth0 JWT verification and `sub` hashing (TDD)

**Files (2):** `apps/api/src/auth.test.ts`, `apps/api/src/auth.ts`

- **Red**: Create `apps/api/src/auth.test.ts` testing:
  - `hashSubToUserId`: deterministic UUID v5-shaped output (`8-4-4-4-12`), unique across distinct `sub` values, never contains raw `sub`.
  - `extractBearerToken`: case-insensitive `authorization` header, rejects missing, non-`Bearer`, empty, and whitespace-containing tokens.
  - `verifyRequestAuth`: returns `{ userId }` for valid token, throws `AuthError` (`401`) on missing header/verifier rejection/non-string `sub`, and throws `AuthConfigError` (`500`) when `AUTH0_ISSUER_URL` or `AUTH0_AUDIENCE` is unset.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/auth.ts` using `node:crypto` and `aws-jwt-verify` (`JwtRsaVerifier.create`).
- **Refactor**: Keep error messages generic with zero token or upstream error leakage.
- **Checks**: All root checks pass.

### Milestone 3: Shared DynamoDB client and response/error helpers

**Files (1):** `apps/api/src/db.ts`

- **Red**: Confirm `test -f apps/api/src/db.ts` exits non-zero.
- **Green**: Create `apps/api/src/db.ts` exporting `TABLE_NAME`, `ddb` (`DynamoDBDocumentClient` honoring optional `DYNAMODB_ENDPOINT`), `jsonResponse` (adds `content-type: application/json` and `x-content-type-options: nosniff`), and `handleError` (`AuthError` -> `401`; unexpected -> safe `logger.error` + `500`).
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 4: `POST /channels` Lambda handler (TDD)

**Files (2):** `apps/api/src/http/createChannel.test.ts`, `apps/api/src/http/createChannel.ts`

- **Red**: Create `apps/api/src/http/createChannel.test.ts` using `aws-sdk-client-mock` covering:
  - Valid JWT + payload writes `CHAN#<id> | META` with `creatorId`, `hostOnly`, `permanentChat`, `videoId: null`, `state: "PAUSED"`, `positionSec: 0`, `updatedAtMs`, and returns `201`.
  - Missing/invalid auth returns `401`.
  - Invalid JSON, invalid schema, or extra PII field (`email`) returns `400`.
  - Unexpected DynamoDB error returns `500` without leaking internals.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/http/createChannel.ts` using `verifyRequestAuth`, `CreateChannelRequestSchema`, `PutCommand` with `ConditionExpression: "attribute_not_exists(PK)"`, `jsonResponse`, and `handleError`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 5: `GET /channels/:id/state` Lambda handler (TDD)

**Files (2):** `apps/api/src/http/getChannelState.test.ts`, `apps/api/src/http/getChannelState.ts`

- **Red**: Create `apps/api/src/http/getChannelState.test.ts` using `aws-sdk-client-mock` covering:
  - Returns `200` with channel meta, queue items sorted by `position`, and server-computed `currentPosition` (`PLAYING` and `PAUSED`).
  - Returns `401` (unauth), `400` (invalid `:id` including `#`/`..`), and `404` (missing channel).
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/http/getChannelState.ts` using `IdSchema`, `GetCommand`, `QueryCommand` (`begins_with(SK, :prefix)`), `computePlaybackPosition`, and `ChannelStateResponseSchema.parse`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 6: `POST /channels/:id/invites` Lambda handler (TDD)

**Files (2):** `apps/api/src/http/createInvite.test.ts`, `apps/api/src/http/createInvite.ts`

- **Red**: Create `apps/api/src/http/createInvite.test.ts` using `aws-sdk-client-mock` covering:
  - Host receives `201` with random `inviteToken` and 7-day `expiresAt`; stored DynamoDB item uses `PK: INVITE#<sha256(token)>`, `SK: META`, `isActive: true`, and never contains plaintext `inviteToken`.
  - Non-host receives `403`; missing channel receives `404`; unauth receives `401`; bad `:id` receives `400`.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/http/createInvite.ts` using `randomBytes(32).toString("base64url")`, SHA-256 hex hashing, `CreateInviteResponseSchema`, and host check (`channel.creatorId !== userId`).
- **Refactor**: Confirm neither `inviteToken` nor `tokenHash` is logged.
- **Checks**: All root checks pass.

### Milestone 7: `DELETE /invites/:hash` Lambda handler (TDD)

**Files (2):** `apps/api/src/http/revokeInvite.test.ts`, `apps/api/src/http/revokeInvite.ts`

- **Red**: Create `apps/api/src/http/revokeInvite.test.ts` using `aws-sdk-client-mock` covering:
  - Host marks `isActive = false` and receives `200 { revoked: true }` (including idempotent repeat when already inactive).
  - Non-host receives `403` and no `UpdateCommand` is sent.
  - Missing invite or missing channel receives `404`; bad `:hash` receives `400`; unauth receives `401`.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/http/revokeInvite.ts` using `InviteParamsSchema`, `GetCommand`, host check, and `UpdateCommand`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 8: Bundle all 5 HTTP Lambda handlers

**Files (1):** `apps/api/package.json`

- **Red**: Confirm `test -f apps/api/dist/http/createChannel.cjs` exits non-zero.
- **Green**: Update `build` in `apps/api/package.json` to bundle all 5 explicit entrypoints (`health`, `createChannel`, `getChannelState`, `createInvite`, `revokeInvite`) with `esbuild --bundle --platform=node --target=node24 --format=cjs --out-extension:.js=.cjs --outdir=dist/http`.
- **Refactor**: Confirm no `*.test.cjs` files exist under `apps/api/dist/http/`.
- **Checks**: All root checks pass and all 5 `.cjs` files exist in `apps/api/dist/http/`.

### Milestone 9: Terraform `archive` provider, endpoints, and variables

**Files (2 + generated lock):** `infra/main.tf`, `infra/variables.tf`, `infra/.terraform.lock.hcl`

- **Red**: Confirm `infra/main.tf` lacks `hashicorp/archive` and `infra/variables.tf` lacks `auth0_issuer_url`.
- **Green**:
  - Update `infra/main.tf`: add `hashicorp/archive` (`>= 2.4, < 3.0`) and add `apigatewayv2`, `iam`, `lambda`, `logs` to `endpoints`.
  - Update `infra/variables.tf`: add `auth0_issuer_url`, `auth0_audience`, and `extra_cors_origins` with validations per `spec.md`.
  - Run `terraform -chdir=infra init -backend=false`.
- **Refactor**: None.
- **Checks**: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` and all root checks pass.

### Milestone 10: Terraform HTTP API, Lambdas, IAM, CloudWatch, and outputs

**Files (2):** `infra/http_api.tf`, `infra/outputs.tf`

- **Red**: Confirm `test -f infra/http_api.tf` exits non-zero.
- **Green**:
  - Create `infra/http_api.tf` with `for_each` over the 5 handlers: IAM execution role, CloudWatch 7-day log groups, DynamoDB IAM policy (`GetItem`, `PutItem`, `Query`, `UpdateItem` on `aws_dynamodb_table.main.arn` only), `data "archive_file"` zipping each `.cjs` bundle as `index.js`, `nodejs24.x` ARM64 Lambdas, API Gateway HTTP API v2 with CORS and default stage throttling (`20 req/s`, burst `50`), integrations, routes, and permissions.
  - Update `infra/outputs.tf` to add `http_api_id` and `http_api_endpoint`.
- **Refactor**: Confirm IAM policy contains no `Scan`, `DeleteItem`, or wildcard resource (`"*"`).
- **Checks**:
  - `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` exit `0`.
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` exit `0`.
  - `git status -s` shows no `.build/`, `.terraform/`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, secrets, or real emails.

## Notes and Risks

- **Order of `build` and `terraform init/validate`**: Milestone 8 builds all 5 `.cjs` bundles before Milestone 10 references them via `data "archive_file"`.
- **Network access**: Milestone 1 (`npm install`) and Milestone 9 (`terraform init -backend=false` for `hashicorp/archive`) require registry network access.
- **Pre-condition for implementation**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve them before running `/tdd-feature auth-lambda-logger`.
