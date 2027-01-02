---
status: completed
---
# Technical Spec: Websocket lifecycle

## Target Files

- apps/api/src/auth.ts
- apps/api/src/ws/connect.ts
- apps/api/src/ws/connect.test.ts
- apps/api/src/ws/disconnect.ts
- apps/api/src/ws/disconnect.test.ts
- scripts/build-lambdas.mjs
- infra/ws_api.tf
- infra/outputs.tf
- docs/ARCHITECTURE.md

## Architecture Overview

This milestone adds two WebSocket Lambda handlers under `apps/api/src/ws/`, extracts a shared `verifyJwtToken` helper in `apps/api/src/auth.ts`, extends `scripts/build-lambdas.mjs` to bundle `src/ws/*.ts` alongside `src/http/*.ts`, and provisions the API Gateway WebSocket API with separate least-privilege IAM roles in `infra/ws_api.tf`.
`infra/main.tf` and `infra/variables.tf` already declare the required providers, local Floci endpoints (`apigatewayv2`, `iam`, `lambda`, `logs`), and Auth0 variables, so neither file changes.

## Module Contracts

### `apps/api/src/auth.ts`

Extract and export `verifyJwtToken`:

```ts
export async function verifyJwtToken(
  token: string,
  verifyToken?: JwtVerifierFn,
): Promise<{ userId: string }>;
```

- Moves the verifier lookup, `try/catch` wrapping errors in `AuthError`, `payload.sub` validation (`typeof === "string"`, `trim().length > 0`, `!hasUnsafeSubChars`), and `hashSubToUserId(payload.sub)` call out of `verifyRequestAuth`.
- `verifyRequestAuth` calls `extractBearerToken(event.headers)` (throwing `AuthError` if null) and delegates to `verifyJwtToken(token, verifyToken)`.
- Existing behavior and tests in `apps/api/src/auth.test.ts` remain unchanged.

### `apps/api/src/ws/connect.ts` (`$connect`)

Constants:
- `WS_SUBPROTOCOL = "sangam"`
- `CONN_TTL_SECONDS = 86_400` (24 hours)
- `CONNECTION_ID_PATTERN = /^[A-Za-z0-9+/=_-]{1,128}$/` (allows `=` padding used by API Gateway WebSocket IDs; rejects `#`, whitespace, and control chars)
- `SECRET_QUERY_KEYS = new Set(["token", "jwt", "auth", "authorization", "invitetoken"])`
- `INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/`
- `JWT_CHAR_PATTERN = /^[!-~]+$/`

Helpers:
1. `hasSecretQueryParam(query?: Record<string, string | undefined>): boolean`
   - Returns `true` if any key in `query` matches `SECRET_QUERY_KEYS` case-insensitively.
2. `parseWsProtocols(headers?: Record<string, string | undefined>): { jwt: string; inviteToken: string | null } | null`
   - Finds all header entries matching `sec-websocket-protocol` case-insensitively.
   - Returns `null` if count is not `1`, or if value is not a non-empty string.
   - Splits on `,` and trims only ASCII spaces (`replace(/^ +| +$/g, "")`). Rejects empty segments, `\r`, `\n`, `\t`, or non-ASCII padding.
   - Requires length `2` or `3`.
   - Requires part `[0] === "sangam"`.
   - Requires part `[1]` to match `JWT_CHAR_PATTERN`.
   - If length is `3`, requires part `[2].startsWith("invite.")` and remainder matching `INVITE_TOKEN_PATTERN`.
   - Never logs or echoes part `[1]` or part `[2]`.

Handler flow (`APIGatewayProxyWebsocketEventV2` -> `APIGatewayProxyStructuredResultV2`):
1. If `hasSecretQueryParam(event.queryStringParameters)` -> return `jsonResponse(401, { error: "Unauthorized" })`.
2. Validate `event.requestContext?.connectionId` against `CONNECTION_ID_PATTERN` -> `400` `{ error: "Bad Request" }` if invalid.
3. Validate `event.queryStringParameters?.channelId` with `IdSchema` -> `400` `{ error: "Bad Request" }` if invalid.
4. Parse `parseWsProtocols(event.headers)` -> `401` `{ error: "Unauthorized" }` if `null`.
5. Call `await verifyJwtToken(protocols.jwt)` (`AuthError` -> `401`, `AuthConfigError` -> `500` via `handleError`).
6. `GetCommand` `PK: "CHAN#<channelId>"`, `SK: "META"`:
   - Missing -> `404` `{ error: "Not Found" }`.
   - Verify `metaResult.Item.channelId === channelId` if present, else `500`.
7. Determine `role` and optional invite join:
   - If `metaResult.Item.creatorId === userId`: `role = "HOST"`.
   - Else `GetCommand` `PK: "CHAN#<channelId>"`, `SK: "MEMBER#<userId>"`:
     - If present: validate `memberResult.Item.role` with `RoleSchema` (fail closed `500` if corrupt).
     - Else if `protocols.inviteToken`:
       - Compute `nowSec = Math.floor(Date.now() / 1000)` and `tokenHash = createHash("sha256").update(protocols.inviteToken).digest("hex")`.
       - `GetCommand` `PK: "INVITE#<tokenHash>"`, `SK: "META"`.
       - Require item exists, `item.channelId === channelId`, `item.isActive === true`, and `typeof item.expiresAt === "number" && item.expiresAt > nowSec`; otherwise return `403` `{ error: "Forbidden" }`.
       - Set `role = "VIEWER"`, `joinViaInviteHash = tokenHash`.
     - Else return `403` `{ error: "Forbidden" }`.
8. Build `TransactWriteCommand` with `expiresAt = Math.floor(Date.now() / 1000) + CONN_TTL_SECONDS`:
   - `Put` `PK: "CHAN#<channelId>"`, `SK: "CONN#<connectionId>"` (`userId`, `role`, `expiresAt`), `ConditionExpression: "attribute_not_exists(PK)"`.
   - `Put` `PK: "CONN#<connectionId>"`, `SK: "META"` (`channelId`, `userId`, `role`, `expiresAt`), `ConditionExpression: "attribute_not_exists(PK)"`.
   - When `joinViaInviteHash` is set:
     - `ConditionCheck` on `PK: "INVITE#<joinViaInviteHash>"`, `SK: "META"` with `ConditionExpression: "attribute_exists(PK) AND channelId = :channelId AND isActive = :active AND expiresAt > :now"` (prevents TOCTOU race with concurrent revoke or rotation).
     - `Put` `PK: "CHAN#<channelId>"`, `SK: "MEMBER#<userId>"` (`role: "VIEWER"`, `joinedAtMs: Date.now()`), `ConditionExpression: "attribute_not_exists(PK)"`.
9. Catch `TransactionCanceledException`: return `403` if invite `ConditionCheck` failed, else `409` `{ error: "Conflict" }`.
10. Return `{ statusCode: 200, headers: { "Sec-WebSocket-Protocol": "sangam" } }`.

Note: Never use `jsonResponse` on the `200` WebSocket handshake if it sets unexpected headers; return `{ statusCode: 200, headers: { "Sec-WebSocket-Protocol": "sangam" } }` directly. Wrap errors via `handleError(err, "$connect")`.

### `apps/api/src/ws/disconnect.ts` (`$disconnect`)

Handler flow (`APIGatewayProxyWebsocketEventV2` -> `APIGatewayProxyStructuredResultV2`):
1. Validate `event.requestContext?.connectionId` against `CONNECTION_ID_PATTERN` -> `400` `{ error: "Bad Request" }` if invalid.
2. `GetCommand` `PK: "CONN#<connectionId>"`, `SK: "META"`.
3. If missing -> return `jsonResponse(200, { disconnected: true })` (idempotent).
4. Validate `lookupResult.Item.channelId` with `IdSchema` (fail closed `500` via `handleError` if corrupted).
5. `TransactWriteCommand` deleting both:
   - `Delete` `PK: "CONN#<connectionId>"`, `SK: "META"`.
   - `Delete` `PK: "CHAN#<channelId>"`, `SK: "CONN#<connectionId>"`.
6. Return `jsonResponse(200, { disconnected: true })`.

### `scripts/build-lambdas.mjs`

- Replace single `httpSrcDir` / `httpDistDir` variables with a loop over `["http", "ws"]`.
- For each group where `apps/api/src/<group>` exists, bundle all `*.ts` files (excluding `*.test.ts`) to `apps/api/dist/<group>/<name>/index.js` and pack deterministic `apps/api/dist/<group>/<name>.zip` with pinned `1980-01-01T00:00:00Z` mtime and `TZ=UTC`.

## Terraform Contracts

### `infra/ws_api.tf`

```hcl
locals {
  ws_handlers = {
    connect    = "$connect"
    disconnect = "$disconnect"
  }
}
```

Resources:
- `aws_cloudwatch_log_group.ws` (`for_each = local.ws_handlers`, `name = "/aws/lambda/${var.project_name}-${var.environment}-ws-${each.key}"`, `retention_in_days = 7`).
- `aws_iam_role.ws_connect_exec` (`${var.project_name}-${var.environment}-ws-connect-exec`, assumes `lambda.amazonaws.com` reusing `data.aws_iam_policy_document.lambda_assume.json`).
  - `aws_iam_role_policy.ws_connect_logs`: `logs:CreateLogStream`, `logs:PutLogEvents` on `["${aws_cloudwatch_log_group.ws["connect"].arn}:*"]`.
  - `aws_iam_role_policy.ws_connect_dynamodb`: `dynamodb:GetItem`, `dynamodb:PutItem` on `[aws_dynamodb_table.main.arn]` (supports `TransactWriteItems` `Put` + `ConditionCheck` — no `UpdateItem`, `DeleteItem`, `Query`, `Scan`, or `*`).
- `aws_iam_role.ws_disconnect_exec` (`${var.project_name}-${var.environment}-ws-disconnect-exec`, assumes `lambda.amazonaws.com`).
  - `aws_iam_role_policy.ws_disconnect_logs`: `logs:CreateLogStream`, `logs:PutLogEvents` on `["${aws_cloudwatch_log_group.ws["disconnect"].arn}:*"]`.
  - `aws_iam_role_policy.ws_disconnect_dynamodb`: `dynamodb:GetItem`, `dynamodb:DeleteItem` on `[aws_dynamodb_table.main.arn]`.
- `aws_lambda_function.ws` (`for_each = local.ws_handlers`):
  - `filename = "${path.module}/../apps/api/dist/ws/${each.key}.zip"`
  - `source_code_hash = filebase64sha256("${path.module}/../apps/api/dist/ws/${each.key}.zip")`
  - `runtime = "nodejs24.x"`, `architectures = ["arm64"]`, `handler = "index.handler"`, `memory_size = 256`, `timeout = 10`.
  - `role = each.key == "connect" ? aws_iam_role.ws_connect_exec.arn : aws_iam_role.ws_disconnect_exec.arn`.
  - `environment.variables`:
    - `connect`: `TABLE_NAME`, `AUTH0_ISSUER_URL`, `AUTH0_AUDIENCE`, `LOG_LEVEL = "info"`.
    - `disconnect`: `TABLE_NAME`, `LOG_LEVEL = "info"` (no `AUTH0_*` env vars).
  - `depends_on` includes log groups and both WS IAM role policies.
- `aws_apigatewayv2_api.ws`: `name = "${var.project_name}-${var.environment}-ws-api"`, `protocol_type = "WEBSOCKET"`, `route_selection_expression = "$request.body.action"`.
- `aws_apigatewayv2_stage.ws`: `api_id = aws_apigatewayv2_api.ws.id`, `name = var.environment`, `auto_deploy = true`.
- `aws_apigatewayv2_integration.ws` (`for_each`): `integration_type = "AWS_PROXY"`, `integration_method = "POST"`, `integration_uri = aws_lambda_function.ws[each.key].invoke_arn`.
- `aws_apigatewayv2_route.ws` (`for_each`): `route_key = each.value`, `target = "integrations/${aws_apigatewayv2_integration.ws[each.key].id}"`.
- `aws_lambda_permission.ws` (`for_each`): `action = "lambda:InvokeFunction"`, `principal = "apigateway.amazonaws.com"`, `source_arn = "${aws_apigatewayv2_api.ws.execution_arn}/*/${each.value}"`.

### `infra/outputs.tf`

Add `ws_api_id` and `ws_api_endpoint`.

### `docs/ARCHITECTURE.md`

Update the `CONN#<connectionId> | META` row in the schema table to include `expiresAt` (+24h safety cleanup), matching `FR-4`.

## Zero-PII and Security Rules

- Reject query params matching `SECRET_QUERY_KEYS` (`token`, `jwt`, `auth`, `authorization`, `invitetoken`) with `401` before parsing headers or calling Auth0.
- Never echo or log the Auth0 JWT or `inviteToken`; echo only `Sec-WebSocket-Protocol: sangam` on `200`.
- Hash `inviteToken` with SHA-256 before lookup; never store plaintext `inviteToken`.
- Map Auth0 `sub` exclusively via `hashSubToUserId(sub)`.
- Use `handleError` / `logger.ts` for errors; never call `console.log(event)`.
- Keep `$connect` and `$disconnect` IAM roles separate; no `Scan`, no wildcard resources, no `execute-api:ManageConnections` until `sync`/`chat` land.
- Give `disconnect` no `AUTH0_*` environment variables.

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| Secret query param rejection (FR-1, FM-1) | `connect.test.ts` | `?token=...`, `?jwt=...`, `?inviteToken=...` return `401` with zero Auth0 or DynamoDB calls |
| `Sec-WebSocket-Protocol` parsing & echo (FR-1, FM-2) | `connect.test.ts` | Duplicate/missing/malformed/extra headers return `401`; valid handshake echoes only `Sec-WebSocket-Protocol: sangam` |
| `HOST` and `MEMBER#` connect (FR-3, FR-4) | `connect.test.ts` | Writes dual `CONN#` items with 24h TTL (`expiresAt = nowSec + 86400`), no `MEMBER#` write |
| Invite join + TOCTOU guard (FR-3, FR-4, FM-6) | `connect.test.ts` | Valid invite writes dual `CONN#` + `MEMBER#<userId>` with `ConditionCheck` on `INVITE#`; inactive/expired/wrong-channel returns `403` |
| `$disconnect` dual delete & idempotency (FR-5, FM-7, FM-8) | `disconnect.test.ts` | Reads lookup, validates `channelId`, deletes both `CONN#` items via `TransactWriteCommand`; missing lookup returns `200`; corrupt `channelId` returns `500` |
| Deterministic WS zip builds (AC-5) | `scripts/build-lambdas.mjs` | Emits `dist/http/*.zip` and `dist/ws/*.zip` with identical SHA-256 across rebuilds and no `*.test.zip` |
| Root checks (AC-6) | `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` | All exit `0` |
| Terraform checks (FR-6, AC-7) | `terraform -chdir=infra fmt -check` + offline `terraform validate` | Both exit `0`; no `Scan`, wildcard `*`, or `ManageConnections` in `infra/ws_api.tf` |

## Notes

- **Build order**: `npm run build --workspace=@sangam/api` must emit `apps/api/dist/ws/*.zip` before `terraform validate` / `apply` evaluates `filebase64sha256`.
- **Floci parity**: Verify manually whether Floci forwards `Sec-WebSocket-Protocol` on API Gateway v2 `$connect` before relying on local WebSocket E2E tests.
- **`execute-api:ManageConnections`**: Intentionally omitted from `infra/ws_api.tf` until `sync` and `chat` handlers are added.
