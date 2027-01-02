---
status: approved
---
# Implementation Plan: Sync queue chat

## Rules for Every Milestone

- Modify at most 2 files per milestone (excluding exempted `package-lock.json`) so every commit stays inside `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Stop after each milestone for review and commit before starting the next.
- Start with Red: run a failing test (logic milestones) or failing check (dependency/infra/docs milestones).
- Active checks after every milestone:
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check`
  - Milestone 6: `terraform -chdir=infra fmt -check` and offline `terraform validate` (do not touch `infra/backend.hcl` or `infra/.terraform/`).
  - Always: `git status -s` shows no `.env*`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, `infra/.build/`, secrets, or real PII.

## Milestones

### Milestone 1: Install `@aws-sdk/client-apigatewaymanagementapi`

**Files (1 + exempt lockfile):** `apps/api/package.json`, `package-lock.json`

- **Red**: Confirm `apps/api/package.json` lacks `@aws-sdk/client-apigatewaymanagementapi`.
- **Green**: Install `@aws-sdk/client-apigatewaymanagementapi` in `@sangam/api` (`npm install --workspace=@sangam/api @aws-sdk/client-apigatewaymanagementapi`).
- **Refactor**: None.
- **Checks**: All root checks pass; confirm 0 npm vulnerabilities.

### Milestone 2: DynamoDB window-bucket rate limiter (TDD)

**Files (2):** `apps/api/src/rateLimit.test.ts`, `apps/api/src/rateLimit.ts`

- **Red**: Create `apps/api/src/rateLimit.test.ts` using `aws-sdk-client-mock` covering:
  - Chat allows 5 calls inside the same 10s window and rejects the 6th (`ConditionalCheckFailedException` -> `false`).
  - Sync allows 10 calls inside the same 10s window and rejects the 11th.
  - Next 10s window uses a new `SK` (`<scope>#<windowStart>`) and sets `expiresAt = windowStart + 10`.
  - Non-conditional DynamoDB errors are rethrown (never silently treated as allowed/limited).
  Run `npm run test --workspace=@sangam/api -- src/rateLimit.test.ts` and verify failure.
- **Green**: Create `apps/api/src/rateLimit.ts` per `spec.md` using a single atomic `UpdateCommand`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 3: Broadcast, `410 Gone` cleanup, body parser, and WS session loader (TDD)

**Files (2):** `apps/api/src/broadcast.test.ts`, `apps/api/src/broadcast.ts`

- **Red**: Create `apps/api/src/broadcast.test.ts` using `aws-sdk-client-mock` covering:
  - `getManagementEndpoint` uses `WS_MANAGEMENT_ENDPOINT` when set, otherwise `https://${domainName}/${stage}`, and throws when missing.
  - `broadcastToChannel` queries paginated `CONN#` rows (bounded at 10 pages, repeated-cursor guard) and sends JSON to all sockets.
  - HTTP `410 Gone` (`GoneException` or `$metadata.httpStatusCode === 410`) deletes both `CHAN#<channelId> | CONN#<connectionId>` and `CONN#<connectionId> | META` without aborting sends to other sockets.
  - Non-410 send failure logs safely via `logger` and returns `false`.
  - `parseWsBody` enforces `4096`-byte limit, non-string body check, strict base64, fatal UTF-8, and JSON parsing.
  - `loadWsSession` returns `400` on invalid `connectionId`, `401` on missing `CONN#` lookup, `404` on missing `CHAN#`, and `500` on corrupt `channelId`/`role`.
  Run `npm run test --workspace=@sangam/api -- src/broadcast.test.ts` and verify failure.
- **Green**: Create `apps/api/src/broadcast.ts` per `spec.md`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 4: `sync` WebSocket Lambda handler (TDD)

**Files (2):** `apps/api/src/ws/sync.test.ts`, `apps/api/src/ws/sync.ts`

- **Red**: Create `apps/api/src/ws/sync.test.ts` using `aws-sdk-client-mock` covering:
  - `VIEWER` is blocked (`403`) on playback/queue actions when `hostOnly === true` (zero writes, zero broadcasts, caller notified).
  - `VIEWER` is allowed when `hostOnly === false`; `HOST`/`MOD` are allowed when `hostOnly === true`.
  - 11th sync event returns `429` with zero mutations.
  - `PLAY` updates `state = "PLAYING"`, `positionSec`, `updatedAtMs`; rejects with `400` when `channel.videoId === null`.
  - `PAUSE` and `SEEK` update `CHAN#<channelId> | META` and broadcast.
  - `QUEUE_ADD` writes `QUEUE#<videoId>` using `computeQueuePosition` (`409` on duplicate).
  - `QUEUE_REMOVE` deletes `QUEUE#<videoId>` matching `position` (`404` if missing/moved).
  - `QUEUE_REORDER` sends a single `UpdateCommand` modifying only `position` (`409` on `fromPosition` mismatch).
  - `QUEUE_CLEAR` queries `QUEUE#` keys and deletes them in chunks of 25 via `BatchWriteCommand`.
  Run `npm run test --workspace=@sangam/api -- src/ws/sync.test.ts` and verify failure.
- **Green**: Create `apps/api/src/ws/sync.ts` per `spec.md`.
- **Refactor**: None.
- **Checks**: All root checks pass.

### Milestone 5: `chat` WebSocket Lambda handler (TDD)

**Files (2):** `apps/api/src/ws/chat.test.ts`, `apps/api/src/ws/chat.ts`

- **Red**: Create `apps/api/src/ws/chat.test.ts` using `aws-sdk-client-mock` covering:
  - `VIEWER` can send `SEND_MESSAGE` even when `hostOnly === true`.
  - Writes `MSG#<paddedMs>#<msgId>` with `expiresAt = nowSec + 2_592_000` when `permanentChat === false`.
  - Omits `expiresAt` key entirely when `permanentChat === true`.
  - Uses `username: userId.slice(0, 8)` and `avatarUrl: null`; rejects spoofed `username`/`email` (`400`).
  - 6th chat message returns `429` with zero writes and zero broadcasts.
  Run `npm run test --workspace=@sangam/api -- src/ws/chat.test.ts` and verify failure.
- **Green**: Create `apps/api/src/ws/chat.ts` per `spec.md`.
- **Refactor**: Confirm `apps/api/dist/ws/sync.zip` and `apps/api/dist/ws/chat.zip` are built automatically by `scripts/build-lambdas.mjs`.
- **Checks**: All root checks pass.

### Milestone 6: Wire `sync` and `chat` routes and IAM in `infra/ws_api.tf`

**Files (1):** `infra/ws_api.tf`

- **Red**: Confirm `grep -n "ws_sync_exec" infra/ws_api.tf` exits non-zero.
- **Green**: Update `infra/ws_api.tf` with:
  - `ws_sync_routes` (7 actions) -> `ws_sync` Lambda + `ws_sync_exec` (`GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `BatchWriteItem` on `SangamTable`, `execute-api:ManageConnections` on `POST/@connections/*`, 7-day `ws_sync` log group, no `AUTH0_*` env vars).
  - `ws_chat_routes` (`SEND_MESSAGE`) -> `ws_chat` Lambda + `ws_chat_exec` (`GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query` on `SangamTable`, `execute-api:ManageConnections` on `POST/@connections/*`, 7-day `ws_chat` log group, no `AUTH0_*` env vars).
  - Per-route `aws_lambda_permission` entries (`/*/<ROUTE_KEY>`).
- **Refactor**: Confirm `grep -nE 'Scan|"\*"' infra/ws_api.tf` matches nothing.
- **Checks**:
  - `terraform -chdir=infra fmt -check` and offline `terraform -chdir=/tmp/tf-validate/infra validate` exit `0`.
  - All root checks pass.

### Milestone 7: Update `docs/ARCHITECTURE.md`

**Files (1):** `docs/ARCHITECTURE.md`

- **Red**: Confirm `Queue Item` row still shows `QUEUE#<paddedPos>#<videoId>` and `Rate Limit` row shows `<action>`.
- **Green**: Update `Queue Item` to `QUEUE#<videoId>` and `Rate Limit` to `<action>#<windowStart>`.
- **Refactor**: None.
- **Checks**: `git status -s` shows only expected files and no secrets/state files.

## Notes and Risks

- **Approval gate**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve all three before running `/tdd-feature sync-queue-chat`.
- **Network access**: Milestone 1 (`npm install --workspace=@sangam/api @aws-sdk/client-apigatewaymanagementapi`) requires npm registry access once.
- **Build order**: `npm run build --workspace=@sangam/api` must produce `apps/api/dist/ws/sync.zip` and `apps/api/dist/ws/chat.zip` before Milestone 6 runs `terraform validate`.
