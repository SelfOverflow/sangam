---
status: approved
---
# Requirements: Sync queue chat

## Context

This milestone implements the real-time WebSocket engine for playback synchronization, fractional-index queue edits, chat persistence with dynamic TTL, RBAC enforcement, DynamoDB-backed rate limiting, and `410 Gone` stale-socket fan-out, aligned with [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
Existing HTTP handlers live in `apps/api/src/http/` and lifecycle handlers live in `apps/api/src/ws/`, so `sync.ts` and `chat.ts` live in `apps/api/src/ws/`, and shared helpers `rateLimit.ts` and `broadcast.ts` live in `apps/api/src/`.

## Actors

- **Host (`HOST`) / Moderator (`MOD`)**: May execute all playback (`PLAY`, `PAUSE`, `SEEK`), queue (`QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR`), and chat (`SEND_MESSAGE`) actions regardless of `hostOnly`.
- **Viewer (`VIEWER`)**: May send `SEND_MESSAGE` always. May execute playback and queue actions only when `hostOnly === false`; blocked with `403` when `hostOnly === true`.
- **Caller without active `CONN#<connectionId> | META` row**: Rejected with `401`.
- **API Gateway WebSocket API**: Routes `$request.body.action` directly (`PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR` -> `sync`; `SEND_MESSAGE` -> `chat`).

## In Scope

1. Install `@aws-sdk/client-apigatewaymanagementapi` in `apps/api/package.json`.
2. `apps/api/src/rateLimit.ts` and `apps/api/src/rateLimit.test.ts`:
   - Atomic DynamoDB counter at `PK: "RATE#<userId>"`, `SK: "<action>"` with 10-second TTL (`expiresAt`).
   - Limits: `5` chat messages / 10s (`chat`), `10` sync events / 10s (`sync`).
3. `apps/api/src/broadcast.ts` and `apps/api/src/broadcast.test.ts`:
   - Queries all `CONN#` rows under `PK: "CHAN#<channelId>"` (bounded pagination).
   - Sends JSON payload via `ApiGatewayManagementApiClient` (`PostToConnectionCommand`).
   - On HTTP `410 Gone` (`GoneException` or `$metadata.httpStatusCode === 410`), deletes both `CHAN#<channelId> | CONN#<connectionId>` and `CONN#<connectionId> | META`.
   - Helper `sendToConnection(endpoint, connectionId, payload)` to return structured `{ error }` feedback to the caller on `400`/`403`/`404`/`409`/`429`.
4. `apps/api/src/ws/sync.ts` and `apps/api/src/ws/sync.test.ts`:
   - Handles `PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR`.
   - Uses `computeQueuePosition` and `SyncMessageSchema` from `@sangam/shared`.
   - Stores queue items at `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` so `QUEUE_REORDER` is a single `UpdateItem` changing only `position`.
5. `apps/api/src/ws/chat.ts` and `apps/api/src/ws/chat.test.ts`:
   - Handles `SEND_MESSAGE` validated with `ChatMessageInputSchema`.
   - Stores `PK: "CHAN#<channelId>"`, `SK: "MSG#<timestampMs>#<msgId>"` with `expiresAt = nowSec + 2_592_000` (30 days) when `permanentChat === false`, and **omits** `expiresAt` when `permanentChat === true`.
   - Uses `username: userId.slice(0, 8)` and `avatarUrl: null` (no spoofing, no Auth0 lookup).
6. Update `infra/ws_api.tf`:
   - Add `sync` (7 action routes) and `chat` (`SEND_MESSAGE` route) `nodejs24.x` ARM64 Lambdas with 7-day CloudWatch log retention.
   - Add separate least-privilege IAM roles (`ws_sync_exec`, `ws_chat_exec`) with scoped DynamoDB actions on `aws_dynamodb_table.main.arn` and `execute-api:ManageConnections` scoped strictly to this WebSocket API stage `POST/@connections/*`.
7. Update `docs/ARCHITECTURE.md` queue sort-key row to `QUEUE#<videoId>`.

## Out of Scope

- Separate `username`/`avatarUrl` profile sync from Auth0 (fallback uses `userId.slice(0, 8)` and `null`).
- History pagination HTTP route for `MSG#` rows.
- Frontend WebSocket client changes (`apps/web`).
- `MOD` promotion/demotion endpoints (RBAC still checks `role === "HOST" || role === "MOD"`).

## Functional Requirements

- **FR-1 (Rate limiter)**:
  - `checkRateLimit(userId: string, scope: "chat" | "sync"): Promise<boolean>`
  - Uses fixed 10-second window bucket (`windowStart = Math.floor(nowSec / 10) * 10`, `SK: "${scope}#${windowStart}"` or `SK: scope` with conditional reset when `expiresAt <= nowSec`).
  - Allows up to `5` requests per 10s for `"chat"` and `10` requests per 10s for `"sync"`.
  - Rejects the 6th `"chat"` call and 11th `"sync"` call inside the same 10-second window without increasing the count beyond the limit.

- **FR-2 (Broadcast and `410 Gone` cleanup)**:
  - Resolves API Gateway management endpoint from `event.requestContext` (`https://${domainName}/${stage}`) or optional `WS_MANAGEMENT_ENDPOINT` env override (for Floci/local testing).
  - Queries `PK: "CHAN#<channelId>"`, `SK begins_with "CONN#"` (paginated with a safety cap).
  - Posts JSON payload to every connection in parallel (`Promise.allSettled`).
  - When a `PostToConnectionCommand` fails with `GoneException` or `$metadata.httpStatusCode === 410`, atomically deletes both `CHAN#<channelId> | CONN#<connectionId>` and `CONN#<connectionId> | META`.
  - Non-410 send failures log `{ route, errorName }` safely via `logger.error` and never abort fan-out to other sockets.

- **FR-3 (Connection lookup, RBAC, and validation)**:
  - Both `sync` and `chat` validate `event.requestContext.connectionId` and load `CONN#<connectionId> | META` (`401` if missing).
  - Validate `channelId` (`IdSchema`), `userId` (`IdSchema`), and `role` (`RoleSchema`).
  - Load `CHAN#<channelId> | META` (`404` if missing; verify `channelId` matches).
  - Reject oversized `event.body` (`> 4096` bytes) and invalid JSON/Zod payloads with `400`.
  - On `400`/`403`/`404`/`409`/`429`, send `{ error }` JSON back to the caller connection (best-effort) and return the matching HTTP status code.

- **FR-4 (`sync.ts`)**:
  - If `channel.hostOnly === true && role !== "HOST" && role !== "MOD"`, send `{ error: "Forbidden" }` and return `403` before running rate limit or mutating state.
  - Check `checkRateLimit(userId, "sync")` -> `429` if exceeded.
  - Actions:
    - `PLAY`: requires existing `channel.videoId !== null` (else `400`); updates `state = "PLAYING"`, `positionSec`, `updatedAtMs`.
    - `PAUSE`: updates `state = "PAUSED"`, `positionSec`, `updatedAtMs`.
    - `SEEK`: updates `positionSec = msg.seekSec`, `updatedAtMs`.
    - `QUEUE_ADD`: computes `position = computeQueuePosition(msg.prevPosition, msg.nextPosition)`; writes `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` (`attribute_not_exists(SK)` -> `409` on duplicate video).
    - `QUEUE_REMOVE`: deletes `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` (checking `position = :pos` -> `404` if missing/moved).
    - `QUEUE_REORDER`: computes `newPosition = computeQueuePosition(msg.prevPosition, msg.nextPosition)`; updates **only** `SET #pos = :newPos` on `PK: "CHAN#<channelId>"`, `SK: "QUEUE#<videoId>"` (checking `attribute_exists(SK) AND #pos = :fromPos` -> `404`/`409` on mismatch).
    - `QUEUE_CLEAR`: queries all `QUEUE#` keys for the channel and deletes them in chunks of 25 (`BatchWriteCommand`).
  - Broadcasts the event (including server-assigned `updatedAtMs` / `position` / `senderId: userId`) to all channel connections.

- **FR-5 (`chat.ts`)**:
  - Any authenticated channel member (`HOST`, `MOD`, `VIEWER`) may send chat even when `hostOnly === true`.
  - Check `checkRateLimit(userId, "chat")` -> `429` if exceeded.
  - Builds `ChatMessageEvent` (`msgId: randomUUID()`, `senderId: userId`, `username: userId.slice(0, 8)`, `avatarUrl: null`, `text: parsed.data.text`, `createdAtMs: nowMs`).
  - Writes `PK: "CHAN#<channelId>"`, `SK: "MSG#<paddedTimestampMs>#<msgId>"` (`expiresAt = Math.floor(nowMs / 1000) + 2_592_000` when `permanentChat === false`; attribute **omitted** when `permanentChat === true`).
  - Broadcasts `{ action: "MESSAGE", ...event }` to all channel connections.

- **FR-6 (Infrastructure)**:
  - Attach `PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR` route keys to `sync`, and `SEND_MESSAGE` to `chat` in `infra/ws_api.tf`.
  - Separate IAM roles `ws_sync_exec` and `ws_chat_exec` with 7-day CloudWatch log retention, `SangamTable` ARN only, and `execute-api:ManageConnections` scoped to `POST/@connections/*` on this WebSocket API stage only.
  - Neither `sync` nor `chat` receives `AUTH0_*` env vars (JWT verification already happened at `$connect`).

## Failure Modes and Edge Cases

- **FM-1 (Unregistered/stale socket)**: Missing `CONN#<id> | META` returns `401` with zero mutations.
- **FM-2 (RBAC bypass attempt)**: `VIEWER` calling any playback/queue action while `hostOnly === true` returns `403` with zero writes and zero broadcasts.
- **FM-3 (Rate limit exceeded)**: 6th chat / 11th sync in 10s returns `429` with zero writes and zero broadcasts.
- **FM-4 (Queue precision exhausted)**: `computeQueuePosition` throwing `RangeError` returns `400`.
- **FM-5 (Stale `410 Gone` socket)**: Both `CONN#` rows are deleted immediately; remaining sockets still receive the broadcast.
- **FM-6 (Oversized/malformed JSON or extra PII field)**: Rejected with `400` (`z.strictObject` drops unknown keys like `email` or spoofed `username`).
- **FM-7 (Floci endpoint override)**: `WS_MANAGEMENT_ENDPOINT` (optional) lets local Floci tests reach API Gateway management API over HTTP.

## Security and PII Boundaries

- Never accept `userId`, `role`, `channelId`, `username`, or `avatarUrl` from the WebSocket message body; derive identity strictly from `CONN#<connectionId> | META`.
- Never log raw message bodies, `text`, `event`, or headers via `logger`.
- No `Scan`, no wildcard IAM resources, no `AUTH0_*` env vars on `sync`/`chat`.
- Scope `execute-api:ManageConnections` strictly to `arn:aws:execute-api:${var.aws_region}:${data.aws_caller_identity.current.account_id}:${aws_apigatewayv2_api.ws.id}/${var.environment}/POST/@connections/*`.
- Reject `event.body` larger than `4096` bytes before `JSON.parse`.

## Acceptance Criteria

1. `rateLimit.test.ts` proves the 5th chat message is allowed, the 6th within 10s is rejected, the 10th sync event is allowed, the 11th within 10s is rejected, and items expire after 10s.
2. `broadcast.test.ts` proves fan-out sends JSON to all channel connections and deletes both `CONN#` rows on HTTP `410 Gone` without aborting other sends.
3. `sync.test.ts` proves `VIEWER` is blocked when `hostOnly === true`, `QUEUE_REORDER` issues a single `UpdateCommand` modifying only `position`, `PLAY` with `videoId: null` returns `400`, `QUEUE_CLEAR` batches deletes, and rate limit returns `429`.
4. `chat.test.ts` proves `VIEWER` can chat when `hostOnly === true`, `expiresAt` is `+30 days` when `permanentChat === false` and omitted when `true`, and the 6th message in 10s returns `429`.
5. `scripts/build-lambdas.mjs` outputs deterministic zips for `sync.zip` and `chat.zip` alongside existing handlers.
6. `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` all exit `0`.
7. `terraform -chdir=infra fmt -check` and offline `terraform validate` exit `0`.
