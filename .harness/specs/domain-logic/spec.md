---
status: completed
---
# Technical Spec: Shared domain logic

## Target Files

- packages/shared/package.json
- packages/shared/tsconfig.json
- packages/shared/src/youtube.ts
- packages/shared/src/sync.ts
- packages/shared/src/queue.ts
- packages/shared/src/schemas.ts
- packages/shared/src/index.ts
- packages/shared/tests/youtube.test.ts
- packages/shared/tests/sync.test.ts
- packages/shared/tests/queue.test.ts
- packages/shared/tests/schemas.test.ts

## Architecture Overview

This milestone adds pure, platform-agnostic domain logic and strict Zod v4 contracts to `@sangam/shared`.
It does not modify root tooling, `tsconfig.base.json`, `apps/web`, `apps/api`, or `infra/`.
`packages/shared` uses `"module": "ESNext"`, `"moduleResolution": "bundler"`, `"emitDeclarationOnly": true`, and `esbuild` (`--bundle --platform=neutral --format=esm --packages=external --outfile=dist/index.js`) so all imports and re-exports are extensionless (no `.js` extensions) while `dist/index.js` runs cleanly in Node ESM and `dist/*.d.ts` declarations remain available.
Unit tests live in `packages/shared/tests/*.test.ts` to match `packages/shared/tests/index.test.ts`.

## Module Contracts

### `packages/shared/src/youtube.ts`

```ts
export const YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;
export function extractYouTubeVideoId(rawUrl: string): string | null;
```

Rules:
- Trim `rawUrl`. Return `null` for empty strings or unparseable URLs.
- Allow only `http:` and `https:` protocols.
- Reject URLs with embedded credentials (`url.username` or `url.password`).
- Lowercase `url.hostname` and match against exact allowlists:
  - Standard hosts: `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtube-nocookie.com`.
  - Short host: `youtu.be`.
- On `youtu.be`, split `url.pathname` on `/` (filter empty segments). Require exactly 1 segment matching `YOUTUBE_VIDEO_ID_PATTERN`.
- On standard hosts:
  - If `url.pathname === "/watch"`, require `url.searchParams.getAll("v").length === 1` and validate that single `v` value against `YOUTUBE_VIDEO_ID_PATTERN`.
  - Otherwise split `url.pathname` on `/` (filter empty segments). Require exactly 2 segments where segment `0` is `shorts`, `embed`, or `live`, and segment `1` matches `YOUTUBE_VIDEO_ID_PATTERN`.
- Reject bare 11-character IDs, lookalike hosts (`evil-youtube.com`, `youtube.com.evil.com`), extra path segments, and non-`http:`/`https:` schemes.

### `packages/shared/src/sync.ts`

```ts
export type PlaybackState = "PLAYING" | "PAUSED";

export interface ComputePlaybackPositionInput {
  state: PlaybackState;
  positionSec: number;
  updatedAtMs: number;
  serverNowMs: number;
  durationSec?: number;
}

export function computePlaybackPosition(
  input: ComputePlaybackPositionInput,
): number;
```

Rules:
- Throw `RangeError` if `positionSec`, `updatedAtMs`, or `serverNowMs` is not finite (`Number.isFinite`).
- If `durationSec !== undefined`, throw `RangeError` if it is not finite or `< 0`.
- Clamp `base = Math.max(0, positionSec)`.
- If `state === "PAUSED"`, set `raw = base`.
- If `state === "PLAYING"`, set `raw = base + Math.max(0, serverNowMs - updatedAtMs) / 1000`.
- If `durationSec !== undefined`, return `Math.min(raw, durationSec)`. Otherwise return `raw`.

### `packages/shared/src/queue.ts`

```ts
export const QUEUE_INDEX_STEP = 1000;

export function computeQueuePosition(
  prev: number | null,
  next: number | null,
): number;
```

Rules:
- Throw `RangeError` if a non-null `prev` or `next` is not finite.
- `(null, null)` returns `1000`.
- `(null, next)` computes `next > 0 ? next / 2 : next - 1000`. Throw `RangeError` if `!Number.isFinite(pos) || pos >= next`.
- `(prev, null)` computes `prev + 1000`. Throw `RangeError` if `!Number.isFinite(pos) || pos <= prev`.
- `(prev, next)`:
  - Throw `RangeError` if `prev >= next`.
  - Compute `midpoint = prev + (next - prev) / 2` to avoid overflow.
  - Throw `RangeError` if `!Number.isFinite(midpoint) || midpoint <= prev || midpoint >= next`.
  - Return `midpoint`.

### `packages/shared/src/schemas.ts`

Use `z.strictObject(...)` (Zod v4) for every object schema so unknown properties fail validation.

Primitives:
- `RoleSchema`: `z.enum(["HOST", "MOD", "VIEWER"])`
- `PlaybackStateSchema`: `z.enum(["PLAYING", "PAUSED"])`
- `VideoIdSchema`: `z.string().regex(YOUTUBE_VIDEO_ID_PATTERN)`
- `NonNegativeFiniteNumberSchema`: `z.number().finite().nonnegative()`
- `HttpsUrlSchema`: `z.string()` refined to parse with `new URL(value)` and require `url.protocol === "https:"`
- `TitleSchema`: `z.string().trim().min(1).max(120)`
- `UsernameSchema`: `z.string().trim().min(1).max(40)`
- `ChatTextSchema`: `z.string().trim().min(1).max(500)`
- `IdSchema`: `z.string().trim().min(1).max(128)`
- `InviteHashSchema`: `z.string().regex(/^[a-fA-F0-9]{64}$/)`

HTTP contracts:
- `CreateChannelRequestSchema`: `{ title: TitleSchema, hostOnly: z.boolean(), permanentChat: z.boolean() }`
- `QueueItemSchema`: `{ videoId: VideoIdSchema, title: TitleSchema, position: z.number().finite(), addedBy: IdSchema }`
- `ChannelMetaSchema`: `{ channelId: IdSchema, creatorId: IdSchema, title: TitleSchema, hostOnly: z.boolean(), permanentChat: z.boolean(), videoId: VideoIdSchema.nullable(), state: PlaybackStateSchema, positionSec: NonNegativeFiniteNumberSchema, updatedAtMs: NonNegativeFiniteNumberSchema }`
- `ChannelStateResponseSchema`: `{ channel: ChannelMetaSchema, queue: z.array(QueueItemSchema), currentPosition: NonNegativeFiniteNumberSchema }`
- `CreateInviteResponseSchema`: `{ inviteToken: z.string().min(1), expiresAt: z.number().int().positive() }`
- `InviteParamsSchema`: `{ hash: InviteHashSchema }`

WebSocket contracts:
- `SyncMessageSchema` (`z.discriminatedUnion("action", [...])`):
  - `PLAY`: `{ action: "PLAY", positionSec: NonNegativeFiniteNumberSchema }`
  - `PAUSE`: `{ action: "PAUSE", positionSec: NonNegativeFiniteNumberSchema }`
  - `SEEK`: `{ action: "SEEK", seekSec: NonNegativeFiniteNumberSchema }`
  - `QUEUE_ADD`: `{ action: "QUEUE_ADD", videoId: VideoIdSchema, title: TitleSchema, prevPosition: z.number().finite().nullable(), nextPosition: z.number().finite().nullable() }`
  - `QUEUE_REMOVE`: `{ action: "QUEUE_REMOVE", videoId: VideoIdSchema, position: z.number().finite() }`
  - `QUEUE_REORDER`: `{ action: "QUEUE_REORDER", videoId: VideoIdSchema, fromPosition: z.number().finite(), prevPosition: z.number().finite().nullable(), nextPosition: z.number().finite().nullable() }`
  - `QUEUE_CLEAR`: `{ action: "QUEUE_CLEAR" }`
- `ChatMessageInputSchema`: `{ action: "SEND_MESSAGE", text: ChatTextSchema }`
- `ChatMessageEventSchema`: `{ msgId: IdSchema, senderId: IdSchema, username: UsernameSchema, avatarUrl: HttpsUrlSchema.nullable(), text: ChatTextSchema, createdAtMs: NonNegativeFiniteNumberSchema }`
- `WebSocketMessageSchema`: `z.discriminatedUnion("action", [...SyncMessageSchema.options, ChatMessageInputSchema])`

Export inferred TypeScript types (`z.infer<typeof ...>`) alongside every schema.

### `packages/shared/tsconfig.json` and `packages/shared/package.json`

- `tsconfig.json`: set `"module": "ESNext"`, `"moduleResolution": "bundler"`, `"declaration": true`, `"emitDeclarationOnly": true`, keeping `outDir: "dist"`, `rootDir: "src"`, and `include: ["src"]`.
- `package.json`:
  - Add `"esbuild": "^0.28.2"` to `devDependencies` (matches `apps/api`).
  - Set `"build": "esbuild src/index.ts --bundle --platform=neutral --format=esm --packages=external --outfile=dist/index.js && tsc"`.
  - Keep `"typecheck": "tsc --noEmit"`, `"lint": "eslint src"`, and `"test": "vitest run --passWithNoTests"`.
  - `shortcut: dev script watches declarations with tsc --watch; run npm run build --workspace=@sangam/shared if runtime dist/index.js must refresh`.

### `packages/shared/src/index.ts`

Keep existing `HealthResponseSchema`, `HealthResponse`, `ErrorResponseSchema`, `ErrorResponse`, and `isHealthResponse`.
Re-export `*` from `./youtube`, `./sync`, `./queue`, and `./schemas` (extensionless).

## Zero-PII and Security Rules

- Define zero PII fields (`email`, `name`, `sub`, `ip`, `sourceIp`, `authorization`) in any schema.
- Reject unknown properties on every object schema via `z.strictObject(...)` so callers cannot smuggle extra PII fields past validation.
- Enforce exact YouTube hostname allowlisting and reject embedded credentials and non-`http:`/`https:` schemes.
- Enforce `https:`-only `avatarUrl`.
- Keep all modules free of Node-only and browser-only globals (`new URL` and standard JS math only).

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| YouTube URL allowlist & spoofing (FR-1, FM-1, AC-1) | `packages/shared/tests/youtube.test.ts` | Extracts valid 11-char IDs from `/watch?v=`, `/shorts/`, `/embed/`, `/live/`, and `youtu.be/`; rejects bare IDs, lookalike hosts, duplicate `v` params, credentials, non-http(s) schemes, and bad lengths |
| Sync math & clock skew (FR-2, FM-2, AC-2) | `packages/shared/tests/sync.test.ts` | Computes elapsed time when `PLAYING`, returns base when `PAUSED`, clamps negative `positionSec`/clock skew to `0`, clamps to `durationSec`, throws `RangeError` on `NaN`/`Infinity`/negative `durationSec` |
| Fractional indexing & precision (FR-3, FM-3, AC-3) | `packages/shared/tests/queue.test.ts` | Returns `1000` for empty, `next / 2` / `next - 1000` for head, `prev + 1000` for tail, `1500` between `1000` and `2000`; throws `RangeError` on non-finite, `prev >= next`, or exhausted float gap |
| Strict Zod schemas & PII rejection (FR-4, FM-4, AC-4) | `packages/shared/tests/schemas.test.ts` | Accepts valid HTTP/WS payloads; rejects invalid actions, oversized strings, non-HTTPS `avatarUrl`, negative/non-finite seek, and unknown/PII keys (`email`, `sub`, `ip`) |
| Extensionless imports/exports & runtime bundle (FR-5) | `npm run build --workspace=@sangam/shared && node -e "import('./packages/shared/dist/index.js').then(m => console.log(Object.keys(m)))"` | No `.js` extensions in `packages/shared/src/*.ts`; bundle imports cleanly in Node ESM and emits `dist/*.d.ts` |
| Root verification (AC-5) | `npm test && npm run build && npm run typecheck && npm run lint && npm run format:check` | All exit `0` |
| Test file lint | `npx eslint packages/shared/tests` | Exits `0` |

## Notes

- **Lint scope**: `packages/shared/package.json` runs `eslint src`, so test files are verified explicitly with `npx eslint packages/shared/tests`.
- **Zod v4**: Use `z.strictObject(...)` rather than deprecated v3 patterns.
- **Minimal diff**: Plan milestones in `plan.md` at 2 files per milestone (`*.test.ts` + `*.ts` TDD pairs).
