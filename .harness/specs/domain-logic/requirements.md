---
status: completed
---
# Requirements: Domain logic

## Context

This milestone implements the pure domain logic and Zod validation contracts in `packages/shared` as defined in [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
The monorepo (`package.json`, npm workspaces, Turborepo, `tsconfig.base.json`, `apps/web`, `apps/api`, `infra/`), Vitest (`v5.1.2`), and Zod (`^4.6.7`) are already set up and are not repeated here.

## Actors

- **Web client (`apps/web`)**: Imports YouTube URL parsing, sync math, queue helpers, and Zod schemas from `@sangam/shared`.
- **API Lambda handlers (`apps/api`)**: Imports the same parsers, math, and strict Zod schemas to validate HTTP requests and WebSocket messages at trust boundaries.

## In Scope

1. `packages/shared/src/youtube.ts`: Strict YouTube URL allowlist parser returning an 11-character video ID.
2. `packages/shared/src/sync.ts`: Late-joiner playback position calculator.
3. `packages/shared/src/queue.ts`: Fractional index helper for queue reordering.
4. `packages/shared/src/schemas.ts`: Strict Zod schemas for HTTP requests/responses and WebSocket messages (channel, queue, chat, and playback sync).
5. Re-export the new modules from `packages/shared/src/index.ts` using extensionless paths (no `.js` extensions in imports or re-exports).
6. Update `packages/shared/tsconfig.json` and `packages/shared/package.json` to use `module: "ESNext"`, `moduleResolution: "bundler"`, `emitDeclarationOnly: true`, and `esbuild` bundling for `dist/index.js` so extensionless imports work in TypeScript and Node ESM.
7. Vitest unit tests under `packages/shared/tests/*.test.ts` (matching existing `packages/shared/tests/index.test.ts`; no test files inside `src/`).

## Out of Scope

- Already completed monorepo setup (`package.json`, workspaces, `tsconfig.base.json`, `apps/web`, `apps/api`, `infra/`, Vitest, Zod).
- DynamoDB persistence, Auth0 JWT verification, Lambda HTTP/WebSocket handlers, and UI components.
- YouTube Data API calls or video metadata fetching.
- Rebalancing an entire queue in storage (only midpoint calculation and precision-exhaustion error are in scope).

## Functional Requirements

- **FR-1 (YouTube URL allowlist)**: Extract an 11-character video ID matching `/^[a-zA-Z0-9_-]{11}$/` from valid `http:` or `https:` URLs only.
  - Allowed hostnames (exact match, case-insensitive): `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtube-nocookie.com`, and `youtu.be`.
  - Allowed paths:
    - On `youtube.com` / `www.youtube.com` / `m.youtube.com` / `music.youtube.com` / `youtube-nocookie.com`: `/watch` (`v` query param), `/shorts/<id>`, `/embed/<id>`, `/live/<id>`.
    - On `youtu.be`: `/<id>`.
  - Return `null` (or throw? Keep a clear contract in `spec.md`, for example `extractYouTubeVideoId(url: string): string | null`).
- **FR-2 (Playback sync math)**: Export a late-joiner position helper matching `docs/ARCHITECTURE.md`:
  - Returns clamped `positionSec` when `state === "PAUSED"`.
  - Returns clamped `positionSec + Math.max(0, serverNowMs - updatedAtMs) / 1000` when `state === "PLAYING"`.
  - When optional `durationSec` is provided, clamps the result to `[0, durationSec]`.
- **FR-3 (Fractional queue indexing)**: Export a helper using step `1000`:
  - `(null, null)` -> `1000` (empty queue).
  - `(null, next)` -> `next > 0 ? next / 2 : next - 1000` (insert at head).
  - `(prev, null)` -> `prev + 1000` (insert at tail).
  - `(prev, next)` -> `(prev + next) / 2` (insert between; example: `1000` and `2000` -> `1500`).
- **FR-4 (Strict Zod schemas)**: Define `.strict()` Zod schemas for:
  - Shared primitives: `RoleSchema` (`HOST`, `MOD`, `VIEWER`), `PlaybackStateSchema` (`PLAYING`, `PAUSED`), `VideoIdSchema` (`/^[a-zA-Z0-9_-]{11}$/`), `HttpsUrlSchema` (`https:` only), `NonNegativeFiniteNumber`.
  - HTTP contracts: `CreateChannelRequestSchema` (`title`, `hostOnly`, `permanentChat`), `ChannelStateResponseSchema` (channel meta, queue items, `currentPosition`), invite schemas (`CreateInviteResponseSchema`, `InviteParamsSchema`).
  - WebSocket `sync` messages: `PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR`.
  - WebSocket `chat` message: `SEND_MESSAGE`.
  - Chat/member payload fields limited to non-PII fields (`userId`, `username`, `avatarUrl`, `text`).
- **FR-5 (Extensionless imports and exports)**: All source and test files in `packages/shared` must use extensionless relative imports and re-exports (no `.js` extensions). The built `dist/index.js` must still execute cleanly in Node ESM, and `dist/*.d.ts` declarations must still be emitted for `apps/api` and `apps/web`.

## Failure Modes and Edge Cases

- **FM-1 (YouTube spoofing & malformed URLs)**: Reject non-YouTube domains, lookalike hosts (`evil-youtube.com`, `youtube.com.evil.com`), non-`http:`/`https:` schemes (`javascript:`, `ftp:`, `data:`), URLs with embedded credentials (`user@youtube.com`), bare 11-character IDs, extra path segments, and malformed/wrong-length IDs.
- **FM-2 (Sync clock skew & invalid numbers)**: Clamp negative `positionSec` and negative elapsed time (`serverNowMs < updatedAtMs`) to `0`. Throw an `Error` if `positionSec`, `serverNowMs`, `updatedAtMs`, or provided `durationSec` is `NaN` or `Infinity`, or if provided `durationSec < 0`.
- **FM-3 (Queue bounds & float precision exhaustion)**: Throw an `Error` if `prev` or `next` is non-finite, if `prev >= next`, or if the computed midpoint loses precision (`midpoint <= prev || midpoint >= next`).
- **FM-4 (Unexpected fields / PII & oversized inputs)**: Reject any unknown object property via `.strict()` (including `email`, `sub`, `ip`). Enforce max lengths (`title <= 120`, chat `text <= 500`, `username <= 40`, trimmed non-empty strings where required), `https:`-only `avatarUrl`, and non-negative finite `positionSec`/`seekSec`.

## Security and PII Boundaries

- Never accept or define `email`, `name`, `sub`, `ip`, `sourceIp`, `token`, or `authorization` in shared member/chat/channel message schemas.
- Enforce strict domain allowlisting in `youtube.ts` so arbitrary URLs cannot be embedded.
- Enforce `https:`-only `avatarUrl` so `javascript:` or insecure URLs are rejected.
- Enforce `.strict()` on all Zod object schemas so callers cannot smuggle unexpected PII fields through validation.
- Keep `packages/shared` pure and platform-agnostic (zero Node-only or browser-only APIs).

## Acceptance Criteria

1. `packages/shared/tests/youtube.test.ts` verifies valid `/watch?v=`, `/shorts/`, `/embed/`, `/live/`, and `youtu.be/` URLs (including `www`, `m`, `music`, `youtube-nocookie.com`) and rejects bare IDs, lookalike domains, non-http(s) schemes, credentialed URLs, and malformed IDs.
2. `packages/shared/tests/sync.test.ts` verifies `PLAYING` adds elapsed seconds, `PAUSED` returns `positionSec`, negative `positionSec`/clock skew clamp to `0`, optional `durationSec` clamps the upper bound, and `NaN`/`Infinity`/negative `durationSec` throw.
3. `packages/shared/tests/queue.test.ts` verifies empty (`1000`), head (`next / 2` and `<= 0` fallback), tail (`prev + 1000`), midpoint (`1000`, `2000` -> `1500`), inverted bounds throwing, non-finite inputs throwing, and precision exhaustion throwing.
4. `packages/shared/tests/schemas.test.ts` verifies valid HTTP and WebSocket payloads pass, invalid event shapes fail, oversized strings and non-HTTPS `avatarUrl` fail, negative/non-finite seek fails, and unknown/PII fields fail under `.strict()`.
5. `npm test`, `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all pass at the repository root.
