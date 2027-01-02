---
status: completed
---
# Implementation Plan: Websocket lifecycle

## Rules for Every Milestone

- Modify at most 2 files per milestone so every commit stays inside `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Stop after each milestone for review and commit before starting the next.
- Start with Red: run a failing test (logic milestones) or failing check (build/infra/docs milestones).
- Active checks after every milestone:
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check`
  - Milestone 5: `terraform -chdir=infra fmt -check` and offline `terraform validate` (do not touch `infra/backend.hcl` or `infra/.terraform/`).
  - Always: `git status -s` shows no `.env*`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, `infra/.build/`, secrets, or real PII.

## Milestones

### Milestone 1: Extract `verifyJwtToken` helper in `apps/api/src/auth.ts`

**Files (1):** `apps/api/src/auth.ts`

- **Red**: Confirm `grep -n "export async function verifyJwtToken" apps/api/src/auth.ts` exits non-zero.
- **Green**: Extract `verifyJwtToken(token, verifyToken?)` from `verifyRequestAuth` in `apps/api/src/auth.ts`, keeping issuer validation, `JwtVerifier` cache, `hasUnsafeSubChars`, and `hashSubToUserId` identical. Delegate `verifyRequestAuth` to `verifyJwtToken`.
- **Refactor**: None.
- **Checks**: All root checks pass; `apps/api/src/auth.test.ts` and round-1/round-2 adversarial tests pass unchanged.

### Milestone 2: `$connect` WebSocket Lambda handler (TDD)

**Files (2):** `apps/api/src/ws/connect.test.ts`, `apps/api/src/ws/connect.ts`

- **Red**: Create `apps/api/src/ws/connect.test.ts` using `aws-sdk-client-mock` covering:
  - Secret query params (`token`, `jwt`, `auth`, `authorization`, `inviteToken`, case-insensitive) return `401` with zero Auth0 or DynamoDB calls.
  - Missing, duplicate case-varied, non-string, wrong prefix, extra token, control-char, or CRLF-padded `Sec-WebSocket-Protocol` headers return `401`.
  - Invalid/missing `connectionId` (allowing `=`, rejecting `#`/control chars/`>128`) or `channelId` returns `400`.
  - Missing channel returns `404`; mismatched `channelId` returns `500`.
  - Valid `HOST` (`creatorId === userId`) writes dual `CONN#` items with 24-hour TTL (`nowSec + 86400`), skips `MEMBER#` lookup/write, and returns `200` echoing only `Sec-WebSocket-Protocol: sangam`.
  - Valid existing `MEMBER#<userId>` writes dual `CONN#` items with stored `role`, skips `MEMBER#` write, and returns `200`.
  - Valid invite join (`sangam, <jwt>, invite.<token>`) hashes token with SHA-256, verifies `channelId`, `isActive === true`, and `expiresAt > nowSec`, writes dual `CONN#` + `MEMBER#<userId>` with `ConditionCheck` on `INVITE#`, and returns `200` echoing only `sangam`.
  - Unauthorized non-member and missing/inactive/expired/wrong-channel invite return `403` with zero writes.
  - `TransactionCanceledException` on invite `ConditionCheck` returns `403`; other cancellation returns `409`.
  - `AuthConfigError` returns `500`.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/ws/connect.ts` implementing `hasSecretQueryParam`, `parseWsProtocols`, and `handler` per `spec.md` (with narrow `APIGatewayProxyWebsocketEventV2` intersection if `headers`/`queryStringParameters` are missing from `@types/aws-lambda`).
- **Refactor**: Confirm no raw JWT or `inviteToken` is logged or echoed.
- **Checks**: All root checks pass.

### Milestone 3: `$disconnect` WebSocket Lambda handler (TDD)

**Files (2):** `apps/api/src/ws/disconnect.test.ts`, `apps/api/src/ws/disconnect.ts`

- **Red**: Create `apps/api/src/ws/disconnect.test.ts` using `aws-sdk-client-mock` covering:
  - Valid lookup deletes both `CONN#<connectionId> | META` and `CHAN#<channelId> | CONN#<connectionId>` atomically via `TransactWriteCommand` and returns `200`.
  - Missing lookup item returns `200` idempotently with zero `TransactWriteCommand` calls.
  - Invalid/missing `connectionId` returns `400` with zero DynamoDB calls.
  - Corrupt `channelId` (`ch-1#OTHER`) fails closed with `500` and zero deletes.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/ws/disconnect.ts` reusing `CONNECTION_ID_PATTERN` (inline or small shared export? Keep a 1-line regex in `disconnect.ts` so Milestone 3 stays at 2 files).
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 4: Bundle `apps/api/src/ws/*.ts` in `scripts/build-lambdas.mjs`

**Files (1):** `scripts/build-lambdas.mjs`

- **Red**: Confirm `test -f apps/api/dist/ws/connect.zip` exits non-zero.
- **Green**: Loop `scripts/build-lambdas.mjs` over `["http", "ws"]`, emitting deterministic `apps/api/dist/<group>/<name>.zip` files (excluding `*.test.ts`).
- **Refactor**: Confirm `npx eslint scripts/build-lambdas.mjs && npx prettier --check scripts/build-lambdas.mjs` pass, no `*.test.zip` exists, and consecutive builds produce identical SHA-256 hashes for all 7 zips.
- **Checks**: All root checks pass.

### Milestone 5: Terraform WebSocket API, IAM, CloudWatch, and outputs

**Files (2):** `infra/ws_api.tf`, `infra/outputs.tf`

- **Red**: Confirm `test -f infra/ws_api.tf` exits non-zero.
- **Green**:
  - Create `infra/ws_api.tf` with `aws_apigatewayv2_api.ws` (`WEBSOCKET`, `$request.body.action`), `aws_apigatewayv2_stage.ws`, 7-day `aws_cloudwatch_log_group.ws`, separate roles (`ws_connect_exec`: `GetItem`/`PutItem` + `connect` logs; `ws_disconnect_exec`: `GetItem`/`DeleteItem` + `disconnect` logs + no `AUTH0_*` env vars), `nodejs24.x` ARM64 Lambdas pointing to `apps/api/dist/ws/<name>.zip`, `AWS_PROXY` integrations, routes (`$connect`, `$disconnect`), and per-route `aws_lambda_permission.ws`.
  - Update `infra/outputs.tf` to add `ws_api_id` and `ws_api_endpoint`.
- **Refactor**: Confirm `grep -nE 'Scan|ManageConnections|"\*"' infra/ws_api.tf` matches nothing.
- **Checks**:
  - `terraform -chdir=infra fmt -check` and offline `terraform validate` in `/tmp/tf-validate/infra` exit `0`.
  - All root checks pass.

### Milestone 6: Update `docs/ARCHITECTURE.md` schema row

**Files (1):** `docs/ARCHITECTURE.md`

- **Red**: Confirm `CONN#<connectionId>` row in `docs/ARCHITECTURE.md` lacks `expiresAt`.
- **Green**: Add `expiresAt` (+24h safety cleanup) to the `CONN#<connectionId> | META` row in `docs/ARCHITECTURE.md`.
- **Refactor**: None.
- **Checks**: `git status -s` shows only expected files and no secrets/state files.

## Notes and Risks

- **Approval gate**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve all three before running `/tdd-feature websocket-lifecycle`.
- **Build order**: Milestone 4 builds `apps/api/dist/ws/*.zip` before Milestone 5 validates `filebase64sha256`.
- **Floci parity**: Verify manually whether Floci forwards `Sec-WebSocket-Protocol` on API Gateway v2 `$connect`.
