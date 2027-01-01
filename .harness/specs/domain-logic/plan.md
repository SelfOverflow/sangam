---
status: completed
---
# Implementation Plan: Shared domain logic

## Rules for Every Milestone

- Modify at most 2 files per milestone so every commit stays inside `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Commit each milestone separately before starting the next.
- Start with Red: run a failing test (logic milestones) or a failing check (config/export milestones).
- Write the minimum code to pass Green, then run all active checks:
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check`
  - `npx eslint packages/shared/tests` (required because `@sangam/shared`'s `lint` script covers `src/` only).
- Use extensionless relative imports and re-exports inside `packages/shared` (FR-5).
- Root `package-lock.json` is exempted by `.harness/harness.toml` `exempt_paths`.

## Milestones

### Milestone 1: Extensionless bundler build setup for `@sangam/shared`

**Files (2):** `packages/shared/package.json`, `packages/shared/tsconfig.json`

- **Red**: Confirm `packages/shared/tsconfig.json` still uses `NodeNext` and `packages/shared/package.json` lacks `esbuild` (`node -e` check exits non-zero).
- **Green**:
  - Update `packages/shared/tsconfig.json` to `"module": "ESNext"`, `"moduleResolution": "bundler"`, `"declaration": true`, `"emitDeclarationOnly": true`, keeping `outDir: "dist"`, `rootDir: "src"`, and `include: ["src"]`.
  - Update `packages/shared/package.json` to add `"esbuild": "^0.28.2"` in `devDependencies` and set `"build": "esbuild src/index.ts --bundle --platform=neutral --format=esm --packages=external --outfile=dist/index.js && tsc"`.
  - Run `npm install`.
- **Refactor**: None.
- **Checks**: All root checks pass, and `node -e "import('./packages/shared/dist/index.js').then(m => { if (!m.HealthResponseSchema) process.exit(1); })"` exits `0`.

### Milestone 2: YouTube URL allowlist parser (TDD)

**Files (2):** `packages/shared/tests/youtube.test.ts`, `packages/shared/src/youtube.ts`

- **Red**: Create `packages/shared/tests/youtube.test.ts` (extensionless import `../src/youtube`) verifying:
  - Valid `https:` and `http:` URLs across `youtube.com`, `www.`, `m.`, `music.`, `youtube-nocookie.com` (`/watch?v=`, `/shorts/`, `/embed/`, `/live/`) and `youtu.be/<id>`.
  - Rejections (`null`) for empty/invalid URLs, bare 11-char IDs, lookalike hosts (`evil-youtube.com`, `youtube.com.evil.com`), duplicate `v` params, embedded credentials (`user@youtube.com`), extra path segments, non-`http:`/`https:` schemes, and wrong-length IDs.
  Run `npm run test --workspace=@sangam/shared` and verify failure.
- **Green**: Create `packages/shared/src/youtube.ts` exporting `YOUTUBE_VIDEO_ID_PATTERN` and `extractYouTubeVideoId` per `spec.md`.
- **Refactor**: Keep parsing pure (`new URL` only).
- **Checks**: All root checks and `npx eslint packages/shared/tests` pass.

### Milestone 3: Late-joiner playback sync calculator (TDD)

**Files (2):** `packages/shared/tests/sync.test.ts`, `packages/shared/src/sync.ts`

- **Red**: Create `packages/shared/tests/sync.test.ts` (extensionless import `../src/sync`) verifying:
  - `PLAYING` adds elapsed seconds `(serverNowMs - updatedAtMs) / 1000`.
  - `PAUSED` returns clamped `positionSec`.
  - Negative `positionSec` and clock skew (`serverNowMs < updatedAtMs`) clamp to `0`.
  - Optional `durationSec` clamps the upper bound.
  - `NaN`, `Infinity`, and negative `durationSec` throw `RangeError`.
  Run `npm run test --workspace=@sangam/shared` and verify failure.
- **Green**: Create `packages/shared/src/sync.ts` exporting `PlaybackState`, `ComputePlaybackPositionInput`, and `computePlaybackPosition` per `spec.md`.
- **Refactor**: None.
- **Checks**: All root checks and `npx eslint packages/shared/tests` pass.

### Milestone 4: Fractional queue indexing helper (TDD)

**Files (2):** `packages/shared/tests/queue.test.ts`, `packages/shared/src/queue.ts`

- **Red**: Create `packages/shared/tests/queue.test.ts` (extensionless import `../src/queue`) verifying:
  - `(null, null)` returns `1000`.
  - Head insertion: `(null, 1000)` returns `500`, `(null, 0)` returns `-1000`, and `(null, -500)` returns `-1500`.
  - Tail insertion: `(1000, null)` returns `2000`.
  - Midpoint insertion: `(1000, 2000)` returns `1500`.
  - `RangeError` on non-finite inputs, `prev >= next`, and exhausted float precision (midpoint equals `prev` or `next`, head/tail underflow/overflow).
  Run `npm run test --workspace=@sangam/shared` and verify failure.
- **Green**: Create `packages/shared/src/queue.ts` exporting `QUEUE_INDEX_STEP` and `computeQueuePosition` (overflow-safe `prev + (next - prev) / 2`) per `spec.md`.
- **Refactor**: None.
- **Checks**: All root checks and `npx eslint packages/shared/tests` pass.

### Milestone 5: Strict Zod v4 HTTP and WebSocket schemas (TDD)

**Files (2):** `packages/shared/tests/schemas.test.ts`, `packages/shared/src/schemas.ts`

- **Red**: Create `packages/shared/tests/schemas.test.ts` (extensionless import `../src/schemas`, using `it.each` to stay concise under `max_lines = 250`) verifying:
  - Valid HTTP (`CreateChannelRequestSchema`, `ChannelStateResponseSchema`, `CreateInviteResponseSchema`, `InviteParamsSchema`) and WebSocket (`PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR`, `SEND_MESSAGE`, `ChatMessageEventSchema`) payloads pass.
  - Invalid actions/event shapes, oversized strings (`title > 120`, `username > 40`, `text > 500`), non-HTTPS `avatarUrl`, negative/non-finite seek or position, and unknown/PII keys (`email`, `sub`, `ip`) fail under `z.strictObject`.
  Run `npm run test --workspace=@sangam/shared` and verify failure.
- **Green**: Create `packages/shared/src/schemas.ts` using Zod v4 `z.strictObject`, `z.discriminatedUnion("action", [...])`, and extensionless import of `YOUTUBE_VIDEO_ID_PATTERN` from `./youtube`.
- **Refactor**: Keep combined Milestone 5 diff under `250` lines.
- **Checks**: All root checks and `npx eslint packages/shared/tests` pass.

### Milestone 6: Re-export domain modules from `@sangam/shared` entrypoint

**Files (1):** `packages/shared/src/index.ts`

- **Red**: Confirm `node -e "import('./packages/shared/dist/index.js').then(m => { if (!m.extractYouTubeVideoId || !m.computePlaybackPosition || !m.computeQueuePosition || !m.WebSocketMessageSchema) process.exit(1); })"` exits non-zero.
- **Green**: Add extensionless re-exports (`export * from "./youtube"`, `"./sync"`, `"./queue"`, `"./schemas"`) to `packages/shared/src/index.ts`.
- **Refactor**: Confirm zero `.js` relative import/export specifiers exist in `packages/shared/src/*.ts` and `packages/shared/tests/*.ts`.
- **Checks**:
  - `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` exit `0`.
  - `npx eslint packages/shared/tests` exits `0`.
  - Runtime import check on `packages/shared/dist/index.js` exits `0`.
  - `packages/shared/dist/` contains `.d.ts` declarations (`index.d.ts`, `youtube.d.ts`, `sync.d.ts`, `queue.d.ts`, `schemas.d.ts`).
  - `git status -s` shows only `packages/shared/src/index.ts` with no secrets or PII files.

## Notes and Risks

- **`max_lines = 250` in Milestone 5**: `schemas.ts` and `schemas.test.ts` together are the largest pair. Use `it.each` and compact fixtures so the combined diff stays under `250` lines. If it exceeds `250`, split HTTP schemas and WebSocket schemas into separate milestones.
- **Pre-condition for implementation**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve them before running `/tdd-feature domain-logic` (`require_approved_spec = true`).
