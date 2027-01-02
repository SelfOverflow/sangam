---
status: completed
---
# Requirements: Websocket lifecycle

## Context

This milestone implements secure WebSocket handshake authentication, invite-based channel joining, and dual connection tracking in `SangamTable`, as defined in [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
Passing the Auth0 JWT (and optional invite token) in `Sec-WebSocket-Protocol` keeps secrets out of URL query strings, API Gateway logs, and browser history.
Existing HTTP handlers live in `apps/api/src/http/`, so WebSocket handlers live in `apps/api/src/ws/`.

## Actors

- **Channel creator (`HOST`)**: Connects with `Sec-WebSocket-Protocol: sangam, <jwt>` and `?channelId=<id>`. Bypass checks grant role `HOST`.
- **Existing channel member (`MEMBER#<userId>`)**: Connects with `Sec-WebSocket-Protocol: sangam, <jwt>` and `?channelId=<id>`. Uses the stored `role` (`HOST`, `MOD`, or `VIEWER`).
- **Invited user (first-time join)**: Connects with `Sec-WebSocket-Protocol: sangam, <jwt>, invite.<inviteToken>` and `?channelId=<id>`. Receives role `VIEWER` and persists `CHAN#<channelId> | MEMBER#<userId>` atomically on connect.
- **Anonymous or unauthorized caller**: Receives HTTP `401` (invalid/missing JWT or secret in query params) or HTTP `403` (missing membership and no valid invite for that channel).
- **API Gateway WebSocket API**: Terminates TLS, selects message routes via `$request.body.action`, invokes `nodejs24.x` ARM64 Lambdas, and enforces 7-day CloudWatch log retention.

## In Scope

1. `apps/api/src/ws/connect.ts` (`$connect` Lambda handler) and `apps/api/src/ws/connect.test.ts` (TDD with Vitest and `aws-sdk-client-mock`).
2. `apps/api/src/ws/disconnect.ts` (`$disconnect` Lambda handler) and `apps/api/src/ws/disconnect.test.ts` (TDD with Vitest and `aws-sdk-client-mock`).
3. Extend `scripts/build-lambdas.mjs` to bundle `apps/api/src/ws/*.ts` (excluding `*.test.ts`) to deterministic `apps/api/dist/ws/<name>.zip` files alongside `src/http/*.ts`.
4. `infra/ws_api.tf` (plus outputs in `infra/outputs.tf`):
   - API Gateway WebSocket API (`protocol_type = "WEBSOCKET"`, `route_selection_expression = "$request.body.action"`).
   - Stage with `auto_deploy = true`.
   - Two `nodejs24.x` ARM64 Lambdas (`connect`, `disconnect`) with 7-day CloudWatch log groups.
   - Separate least-privilege IAM roles per handler:
     - `connect`: `dynamodb:GetItem` and `dynamodb:PutItem` scoped to `aws_dynamodb_table.main.arn` + logs for `connect` log group only.
     - `disconnect`: `dynamodb:GetItem` and `dynamodb:DeleteItem` scoped to `aws_dynamodb_table.main.arn` + logs for `disconnect` log group only (no `AUTH0_*` env vars).
   - `execute-api:ManageConnections` is deferred until `sync`/`chat` routes are added.
5. Support helper extraction in `apps/api/src/auth.ts` only if needed to reuse `JwtVerifier` verification without duplicating JWT logic.

## Out of Scope

- WebSocket message routes (`sync`, `chat`), `ApiGatewayManagementApi.postToConnection`, and `410 Gone` stale-socket cleanup (next milestone).
- `execute-api:ManageConnections` IAM policy (added with `sync`/`chat` handlers).
- `RATE#` DynamoDB rate-limit records.
- Separate HTTP invite-join endpoint (joining happens via `$connect` with `invite.<inviteToken>`).
- Frontend WebSocket client changes (`apps/web`).

## Functional Requirements

- **FR-1 (`Sec-WebSocket-Protocol` parsing)**:
  - Reject any `$connect` request whose `queryStringParameters` contains secret-like keys (`token`, `jwt`, `auth`, `authorization`, `invitetoken`, case-insensitive) with HTTP `401` before inspecting headers.
  - Read `Sec-WebSocket-Protocol` case-insensitively; reject duplicate case-varied headers or non-string values with HTTP `401`.
  - Split comma-separated values (trimmed ASCII spaces only) and require:
    - Exact protocol marker `"sangam"` as the first token.
    - Exactly one Auth0 JWT token (printable non-whitespace ASCII, no control chars) as the second token.
    - Optional third token prefixed with `"invite."` carrying a non-empty base64url invite token.
  - Reject any extra tokens, empty segments, or malformed formatting with HTTP `401`.
  - Echo **only** `headers: { "Sec-WebSocket-Protocol": "sangam" }` on HTTP `200`; never echo the JWT or invite token.

- **FR-2 (Channel & connection validation)**:
  - Validate `event.requestContext.connectionId` (non-empty string, no `#` or control chars, bounded length `<= 128`).
  - Validate `event.queryStringParameters?.channelId` with `IdSchema` (`400` if missing/invalid).
  - Verify the Auth0 JWT using shared verifier logic from `apps/api/src/auth.ts` (`401` on failure, `500` on `AuthConfigError`).

- **FR-3 (Channel membership and invite join)**:
  - Load `PK: "CHAN#<channelId>"`, `SK: "META"`. Return `404` if missing.
  - Determine `role` and whether to write `MEMBER#<userId>`:
    1. If `channel.creatorId === userId`: `role = "HOST"` (no `MEMBER#` write).
    2. Else load `PK: "CHAN#<channelId>"`, `SK: "MEMBER#<userId>"`: if present, validate stored `role` with `RoleSchema` (no `MEMBER#` write).
    3. Else if `inviteToken` was supplied: compute lowercase SHA-256 hex `tokenHash`, load `PK: "INVITE#<tokenHash>"`, `SK: "META"`, and require:
       - Item exists.
       - `item.channelId === channelId`.
       - `item.isActive === true`.
       - `typeof item.expiresAt === "number" && item.expiresAt > nowSec`.
       - Otherwise return `403`. On success, set `role = "VIEWER"` and include `Put` for `PK: "CHAN#<channelId>"`, `SK: "MEMBER#<userId>"` (`role: "VIEWER"`, `joinedAtMs: nowMs`) with `ConditionExpression: "attribute_not_exists(PK)"`.
    4. Else return `403`.

- **FR-4 (Dual `CONN#` persistence on `$connect`)**:
  - Compute `expiresAt = Math.floor(Date.now() / 1000) + 86_400` (24-hour TTL safety net).
  - Use `TransactWriteCommand` to write atomically:
    1. `PK: "CHAN#<channelId>"`, `SK: "CONN#<connectionId>"` with `{ userId, role, expiresAt }`.
    2. `PK: "CONN#<connectionId>"`, `SK: "META"` with `{ channelId, userId, role, expiresAt }`.
    3. Optional `PK: "CHAN#<channelId>"`, `SK: "MEMBER#<userId>"` (when joining via invite in FR-3).
  - Guard all `Put` items with `attribute_not_exists(PK)` (handle concurrent duplicate invite join safely).
  - Return HTTP `200` with `headers: { "Sec-WebSocket-Protocol": "sangam" }`.

- **FR-5 (`$disconnect` cleanup)**:
  - Validate `event.requestContext.connectionId` (`400` on malformed ID).
  - Load `PK: "CONN#<connectionId>"`, `SK: "META"`.
  - If missing, return HTTP `200` (idempotent disconnect).
  - Validate `item.channelId` with `IdSchema` before constructing `PK: "CHAN#<channelId>"` (fail closed `500` if corrupted).
  - Delete both `CONN#<connectionId> | META` and `CHAN#<channelId> | CONN#<connectionId>` atomically using `TransactWriteCommand` (with `Delete`).
  - Return HTTP `200`.

- **FR-6 (Infrastructure)**:
  - Provision `aws_apigatewayv2_api.ws` (`WEBSOCKET`, `$request.body.action`), stage, integrations (`AWS_PROXY`), routes (`$connect`, `$disconnect`), Lambda permissions scoped to each route key, and 7-day CloudWatch log groups.
  - Export `ws_api_id` and `ws_api_endpoint` in `infra/outputs.tf`.

## Failure Modes and Edge Cases

- **FM-1 (JWT or invite token in query string)**: Return HTTP `401` immediately without calling Auth0 or DynamoDB.
- **FM-2 (Missing/malformed/expired JWT or wrong subprotocol)**: Return HTTP `401`; never log or echo raw tokens.
- **FM-3 (Corrupt `AUTH0_ISSUER_URL` / missing Auth0 env)**: Return HTTP `500` via `handleError`.
- **FM-4 (Missing/invalid `channelId` or `connectionId`)**: Return HTTP `400`.
- **FM-5 (Channel not found)**: Return HTTP `404`.
- **FM-6 (Non-member with missing, inactive, expired, or wrong-channel invite)**: Return HTTP `403`; write zero `CONN#` or `MEMBER#` items.
- **FM-7 (Duplicate disconnect or missing `CONN#` lookup)**: Return HTTP `200` idempotently.
- **FM-8 (Corrupt `channelId` in `CONN#<id> | META` during disconnect)**: Fail closed (`500`) without issuing a delete on an injected `PK`.
- **FM-9 (Floci parity)**: `Sec-WebSocket-Protocol` forwarding on API Gateway v2 `$connect` is unverified on Floci; verify manually before relying on Floci E2E tests.

## Security and PII Boundaries

- Never accept or log JWTs or `inviteToken` in query strings, response bodies, response headers, or error messages.
- Hash `inviteToken` with SHA-256 before DynamoDB lookup; never persist plaintext `inviteToken`.
- Never store or log raw Auth0 `sub`; use `hashSubToUserId(sub)` exclusively.
- Use `apps/api/src/logger.ts` for all error logs (never `console.log(event)`).
- Keep `$connect` and `$disconnect` IAM roles separate from HTTP Lambdas and from each other; omit `Scan` and wildcard resources; omit `execute-api:ManageConnections` until `sync`/`chat` land.
- Give `disconnect` no `AUTH0_*` environment variables.

## Acceptance Criteria

1. `connect.test.ts` proves valid `HOST`, `MEMBER#`, and invite-join handshakes write both `CHAN#<channelId> | CONN#<connectionId>` and `CONN#<connectionId> | META` with 24-hour TTL (plus `MEMBER#<userId>` on invite join) and echo only `Sec-WebSocket-Protocol: sangam`.
2. `connect.test.ts` proves missing/invalid JWT, wrong subprotocol, extra tokens, or secret query params return `401` with zero DynamoDB writes.
3. `connect.test.ts` proves unauthorized non-members and revoked/expired/wrong-channel invites return `403` with zero writes.
4. `disconnect.test.ts` proves `$disconnect` reads `CONN#<connectionId> | META`, validates `channelId`, deletes both `CONN#` rows atomically, and handles missing lookup rows idempotently (`200`).
5. `scripts/build-lambdas.mjs` outputs deterministic zips under `apps/api/dist/http/*.zip` and `apps/api/dist/ws/*.zip` with zero `*.test.zip` files.
6. `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` all exit `0`.
7. `terraform -chdir=infra fmt -check` and offline `terraform validate` exit `0`.
