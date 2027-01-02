---
status: approved
---
# Technical Spec: Sync queue chat

## Target Files

- apps/api/package.json
- apps/api/src/rateLimit.ts
- apps/api/src/rateLimit.test.ts
- apps/api/src/broadcast.ts
- apps/api/src/broadcast.test.ts
- apps/api/src/ws/sync.ts
- apps/api/src/ws/sync.test.ts
- apps/api/src/ws/chat.ts
- apps/api/src/ws/chat.test.ts
- infra/ws_api.tf
- docs/ARCHITECTURE.md

## Architecture Overview

This milestone adds two shared helpers (`apps/api/src/rateLimit.ts`, `apps/api/src/broadcast.ts`), two WebSocket Lambda handlers (`apps/api/src/ws/sync.ts`, `apps/api/src/ws/chat.ts`), and wires them into `infra/ws_api.tf` using separate least-privilege IAM roles with scoped `execute-api:ManageConnections` permissions.
`scripts/build-lambdas.mjs` already scans `apps/api/src/ws/*.ts` (excluding `*.test.ts`, `*.spec.ts`, `*.d.ts`), so it needs zero changes.

## Module Contracts

### `apps/api/package.json`

- Add `@aws-sdk/client-apigatewaymanagementapi` to `dependencies`.

### `apps/api/src/rateLimit.ts`

```ts
export type RateLimitScope = "chat" | "sync";

export const RATE_LIMITS: Record<
  RateLimitScope,
  { limit: number; windowSec: number }
> = {
  chat: { limit: 5, windowSec: 10 },
  sync: { limit: 10, windowSec: 10 },
};

export async function checkRateLimit(
  userId: string,
  scope: RateLimitScope,
  nowSec?: number,
): Promise<boolean>;
```

- Computes `windowStart = Math.floor(ts / windowSec) * windowSec` and `expiresAt = windowStart + windowSec`.
- Uses a single atomic `UpdateCommand` on `PK: "RATE#<userId>"`, `SK: "<scope>#<windowStart>"`:
  - `UpdateExpression: "ADD #count :one SET expiresAt = if_not_exists(expiresAt, :exp)"`
  - `ConditionExpression: "attribute_not_exists(#count) OR #count < :limit"`
  - `ExpressionAttributeNames: { "#count": "count" }`
  - `ExpressionAttributeValues: { ":one": 1, ":exp": expiresAt, ":limit": limit }`
- Returns `true` if allowed; returns `false` on `ConditionalCheckFailedException`; rethrows all other DynamoDB errors.
- Keying by `windowStart` guarantees exact 10-second resets even if DynamoDB TTL deletion lags.

### `apps/api/src/broadcast.ts`

```ts
export interface WsMessageContext {
  connectionId?: string;
  domainName?: string;
  stage?: string;
}

export interface WsMessageEvent {
  requestContext?: WsMessageContext;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export function getManagementEndpoint(ctx?: WsMessageContext): string;
export async function sendToConnection(
  endpoint: string,
  connectionId: string,
  payload: unknown,
  channelId?: string,
): Promise<boolean>;
export async function broadcastToChannel(
  endpoint: string,
  channelId: string,
  payload: unknown,
): Promise<{ sent: number; cleaned: number }>;
```

- `getManagementEndpoint`: returns `process.env.WS_MANAGEMENT_ENDPOINT?.trim()` if set; otherwise builds `https://${ctx.domainName}/${ctx.stage}` (throws `Error` if missing).
- `isGoneError(err)`: returns `true` when `err instanceof Error` and (`err.name === "GoneException"` or `$metadata?.httpStatusCode === 410`).
- `deleteStaleConnection(channelId, connectionId)`: runs `TransactWriteCommand` deleting both `PK: "CHAN#<channelId>"`, `SK: "CONN#<connectionId>"` and `PK: "CONN#<connectionId>"`, `SK: "META"`. Treats pure `TransactionConflict` as already cleaned.
- `sendToConnection`: posts `JSON.stringify(payload)` via `ApiGatewayManagementApiClient` (`PostToConnectionCommand`). On `410 Gone`, calls `deleteStaleConnection` if `channelId` is provided and returns `false`. Logs non-410 errors safely via `logger.error({ route: "ws:post", errorName })` and returns `false`.
- `broadcastToChannel`: queries `PK: "CHAN#<channelId>"`, `SK begins_with "CONN#"` (paginated, capped at `MAX_CONN_PAGES = 10` with repeated-cursor check), extracts `connectionId` from `SK.slice("CONN#".length)`, calls `sendToConnection` across all sockets with `Promise.allSettled`, and returns counts `{ sent, cleaned }`.
- Also exports `parseWsBody(event: WsMessageEvent)` (max `4096` bytes, rejects non-string body, strict base64 + fatal UTF-8 decode if `isBase64Encoded`, parses JSON) shared by `sync.ts` and `chat.ts`.
- Also exports `loadWsSession(event: WsMessageEvent)` returning `{ connectionId, channelId, userId, role, channel }` or a ready error response (`400` bad `connectionId`/missing context, `401` missing `CONN#` lookup, `404` missing `CHAN#`, `500` corrupt `channelId`/`role`).

### `apps/api/src/ws/sync.ts`

Route handler for `PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, and `QUEUE_CLEAR`:
1. Call `loadWsSession(event)`. On error, return (and send `{ error }` best-effort on `400`/`404`).
2. Check RBAC: if `channel.hostOnly === true && role !== "HOST" && role !== "MOD"`, send `{ error: "Forbidden" }` and return `403` (before rate limit or writes).
3. Parse body via `parseWsBody(event)` and validate with `SyncMessageSchema`. On failure, send `{ error: "Bad Request" }` and return `400`.
4. Call `checkRateLimit(userId, "sync")`. If `false`, send `{ error: "Too Many Requests" }` and return `429`.
5. Compute `nowMs = Date.now()` and execute action:
   - `PLAY`: require `channel.videoId !== null` (else `400`). `UpdateCommand` on `CHAN#<channelId> | META` setting `state = "PLAYING"`, `positionSec = msg.positionSec`, `updatedAtMs = nowMs`.
   - `PAUSE`: `UpdateCommand` setting `state = "PAUSED"`, `positionSec = msg.positionSec`, `updatedAtMs = nowMs`.
   - `SEEK`: `UpdateCommand` setting `positionSec = msg.seekSec`, `updatedAtMs = nowMs`.
   - `QUEUE_ADD`: compute `position = computeQueuePosition(msg.prevPosition, msg.nextPosition)` (catch `RangeError` -> `400`). `PutCommand` at `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` with `{ videoId, title, position, addedBy: userId }` and `ConditionExpression: "attribute_not_exists(SK)"` (`ConditionalCheckFailedException` -> `409`).
   - `QUEUE_REMOVE`: `DeleteCommand` at `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` with `ConditionExpression: "attribute_exists(SK) AND #pos = :pos"` (`ConditionalCheckFailedException` -> `404`).
   - `QUEUE_REORDER`: compute `newPosition = computeQueuePosition(msg.prevPosition, msg.nextPosition)` (catch `RangeError` -> `400`). Single `UpdateCommand` at `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` setting **only** `SET #pos = :newPos` with `ConditionExpression: "attribute_exists(SK) AND #pos = :fromPos"` (`ConditionalCheckFailedException` -> `409`).
   - `QUEUE_CLEAR`: query all `QUEUE#` items (capped at `MAX_QUEUE_PAGES = 10`, repeated-cursor guard) and delete them in chunks of 25 via `BatchWriteCommand` (retrying `UnprocessedItems` up to `3` times).
6. Broadcast `{ ...msg, senderId: userId, updatedAtMs: nowMs, ...(computedPosition !== undefined ? { position: computedPosition } : {}) }` via `broadcastToChannel`.
7. Return `jsonResponse(200, { ok: true })`.

### `apps/api/src/ws/chat.ts`

Route handler for `SEND_MESSAGE`:
1. Call `loadWsSession(event)`. (No `hostOnly` check — chat is open to `HOST`, `MOD`, and `VIEWER`.)
2. Parse body via `parseWsBody(event)` and validate with `ChatMessageInputSchema`. On failure, send `{ error: "Bad Request" }` and return `400`.
3. Call `checkRateLimit(userId, "chat")`. If `false`, send `{ error: "Too Many Requests" }` and return `429`.
4. Build `nowMs = Date.now()`, `msgId = randomUUID()`, and validated `ChatMessageEvent`:
   - `{ msgId, senderId: userId, username: userId.slice(0, 8), avatarUrl: null, text: msg.text, createdAtMs: nowMs }`.
5. Build DynamoDB item:
   - `PK: "CHAN#<channelId>"`
   - `SK: "MSG#${String(nowMs).padStart(15, "0")}#${msgId}"`
   - `...chatEvent`
   - Include `expiresAt: Math.floor(nowMs / 1000) + 2_592_000` **only** when `channel.permanentChat === false`; omit the `expiresAt` key completely when `channel.permanentChat === true`.
6. Write with `PutCommand` (`ConditionExpression: "attribute_not_exists(SK)"`).
7. Broadcast `{ action: "MESSAGE", ...chatEvent }` via `broadcastToChannel`.
8. Return `jsonResponse(200, { ok: true })`.

## Terraform Contracts

### `infra/ws_api.tf`

Add to `locals`:
- `ws_sync_routes = toset(["PLAY", "PAUSE", "SEEK", "QUEUE_ADD", "QUEUE_REMOVE", "QUEUE_REORDER", "QUEUE_CLEAR"])`
- `ws_chat_routes = toset(["SEND_MESSAGE"])`
- `ws_management_arn = "arn:aws:execute-api:${var.aws_region}:${data.aws_caller_identity.current.account_id}:${aws_apigatewayv2_api.ws.id}/${var.environment}/POST/@connections/*"`

Add resources:
- `aws_cloudwatch_log_group.ws_sync` and `aws_cloudwatch_log_group.ws_chat` (`retention_in_days = 7`).
- `aws_iam_role.ws_sync_exec`:
  - CloudWatch logs (`ws_sync` log group only).
  - DynamoDB: `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `BatchWriteItem` on `[aws_dynamodb_table.main.arn]`.
  - API Gateway: `execute-api:ManageConnections` on `[local.ws_management_arn]`.
- `aws_iam_role.ws_chat_exec`:
  - CloudWatch logs (`ws_chat` log group only).
  - DynamoDB: `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query` on `[aws_dynamodb_table.main.arn]`.
  - API Gateway: `execute-api:ManageConnections` on `[local.ws_management_arn]`.
- `aws_lambda_function.ws_sync` and `aws_lambda_function.ws_chat` (`nodejs24.x`, `arm64`, `index.handler`, `256` MB, `10`s timeout, `filename = "${path.module}/../apps/api/dist/ws/<name>.zip"`, `source_code_hash = filebase64sha256(...)`, env `{ TABLE_NAME, LOG_LEVEL = "info" }` — no `AUTH0_*` env vars).
- `aws_apigatewayv2_integration.ws_sync` and `aws_apigatewayv2_integration.ws_chat` (`AWS_PROXY`, `POST`).
- `aws_apigatewayv2_route.ws_sync` (`for_each = local.ws_sync_routes`) and `aws_apigatewayv2_route.ws_chat` (`for_each = local.ws_chat_routes`).
- `aws_lambda_permission.ws_sync` (`for_each = local.ws_sync_routes`, `source_arn = "${aws_apigatewayv2_api.ws.execution_arn}/*/${each.value}"`) and `aws_lambda_permission.ws_chat` (`for_each = local.ws_chat_routes`).

### `docs/ARCHITECTURE.md`

- Update the `Queue Item` row sort key from `QUEUE#<paddedPos>#<videoId>` to `QUEUE#<videoId>`.
- Update the `Rate Limit` row sort key from `<action>` to `<action>#<windowStart>`.

## Zero-PII and Security Rules

- Derive `userId`, `role`, and `channelId` exclusively from `CONN#<connectionId> | META` — never from the message body.
- Never log raw `event`, message `text`, `body`, or connection tokens via `logger`.
- Cap `event.body` at `4096` bytes before `JSON.parse`; validate strict base64 and fatal UTF-8.
- No `Scan`, no wildcard IAM resources, no `AUTH0_*` env vars on `sync` or `chat`.
- Scope `execute-api:ManageConnections` strictly to `POST/@connections/*` on this WebSocket API stage.

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| Rate limiter (FR-1, FM-3) | `rateLimit.test.ts` | Allows 5 chat / 10s, rejects 6th; allows 10 sync / 10s, rejects 11th; resets in next 10s window |
| Fan-out & `410 Gone` cleanup (FR-2, FM-5) | `broadcast.test.ts` | Sends JSON to all sockets; deletes both `CONN#` rows on `410` without aborting other sends |
| `sync` RBAC, queue & playback (FR-4, FM-2, FM-4) | `sync.test.ts` | Blocks `VIEWER` on `hostOnly: true` (`403`); `QUEUE_REORDER` sends 1 `UpdateCommand` setting only `position`; `PLAY` with `videoId: null` returns `400`; `QUEUE_CLEAR` batches deletes; rate limit returns `429` |
| `chat` TTL & RBAC (FR-5, FM-3, FM-6) | `chat.test.ts` | Allows `VIEWER` on `hostOnly: true`; sets 30-day `expiresAt` if `permanentChat: false` and omits if `true`; rejects 6th message (`429`); rejects spoofed `username`/`email` (`400`) |
| Root checks & bundles (AC-5, AC-6) | `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` | All exit `0`; `dist/ws/sync.zip` and `dist/ws/chat.zip` created |
| Terraform checks (FR-6, AC-7) | `terraform -chdir=infra fmt -check` + offline `terraform validate` | Both exit `0`; no `Scan` or wildcard `"*"` resource in `infra/ws_api.tf` |

## Notes

- **Dependency install**: `apps/api/package.json` adds `@aws-sdk/client-apigatewaymanagementapi` (requires network once for `npm install`).
- **Build order**: Run `npm run build --workspace=@sangam/api` before `terraform validate` / `apply` so `dist/ws/{sync,chat}.zip` exist.
- **Role-based rate-limit note**: All roles (`HOST`, `MOD`, `VIEWER`) share the same per-user limits (`5` chat / 10s, `10` sync / 10s).
