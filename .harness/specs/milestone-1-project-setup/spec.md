---
status: completed
---
# Technical Spec: Project setup

## Target Files

- package.json
- turbo.json
- tsconfig.base.json
- eslint.config.js
- .prettierrc.json
- .gitignore
- env.example
- infra/README.md
- packages/shared/package.json
- packages/shared/tsconfig.json
- packages/shared/src/index.ts
- apps/api/package.json
- apps/api/tsconfig.json
- apps/api/src/config.ts
- apps/api/src/app.ts
- apps/api/src/server.ts
- apps/api/src/api.test.ts
- apps/web/package.json
- apps/web/tsconfig.json
- apps/web/vite.config.ts
- apps/web/index.html
- apps/web/src/main.tsx
- apps/web/src/App.tsx
- apps/web/src/App.test.tsx

## Architecture Overview

This milestone creates a TypeScript monorepo managed by npm workspaces and Turborepo.
The root `package.json` configures `"workspaces": ["apps/*", "packages/*"]`.
The `infra/` directory holds only `infra/README.md` in Milestone 1 so npm and Turborepo do not manage an empty package.

Dependency graph:

```text
apps/web  ──┐
            ├──▶ packages/shared
apps/api  ──┘
```

All packages use strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`) extending `tsconfig.base.json`.
`packages/shared` uses `"type": "module"` with `module: "NodeNext"` and `moduleResolution: "NodeNext"`.
`apps/api` uses `"type": "module"` with `module: "ESNext"`, `moduleResolution: "bundler"`, and `esbuild` to bundle `dist/server.js` so source files use extensionless relative imports.
`apps/web` uses Vite with `module: "ESNext"` and `moduleResolution: "bundler"`.
`engines.node` is set to `>=20` to stay compatible with LTS and the local `v26.13.0` runtime.

## Workspace and Tooling Contracts

### Root scripts (`package.json`)

- `dev`: `turbo run dev`
- `build`: `turbo run build`
- `typecheck`: `turbo run typecheck`
- `lint`: `turbo run lint`
- `test`: `turbo run test`
- `format`: `prettier --write --no-error-on-unmatched-pattern "apps/**/*.{ts,tsx,js,json,html}" "packages/**/*.{ts,tsx,js,json,html}" package.json turbo.json tsconfig.base.json eslint.config.js .prettierrc.json`
- `format:check`: `prettier --check --no-error-on-unmatched-pattern "apps/**/*.{ts,tsx,js,json,html}" "packages/**/*.{ts,tsx,js,json,html}" package.json turbo.json tsconfig.base.json eslint.config.js .prettierrc.json`

### Turborepo pipeline (`turbo.json`)

- `build`: `dependsOn: ["^build"]`, `outputs: ["dist/**"]`
- `typecheck`: `dependsOn: ["^build"]`
- `test`: `dependsOn: ["^build"]`
- `lint`: `dependsOn: []`
- `dev`: `dependsOn: ["^build"]`, `cache: false`, `persistent: true`

### Tooling

- ESLint 9 flat config (`eslint.config.js`) applies `@eslint/js` recommended rules, `typescript-eslint` recommended rules, and `eslint-plugin-react-hooks` to `apps/web`.
- Ignores `**/dist/**`, `**/node_modules/**`, `**/.turbo/**`, and `**/coverage/**`.
- Prettier (`.prettierrc.json`) sets standard formatting with no extra plugins. Root format scripts target only `apps/`, `packages/`, and root config files so Prettier never checks or rewrites `.md` files, `.harness/**`, or `package-lock.json`.
- `.gitignore` excludes `node_modules/`, `dist/`, `.turbo/`, `coverage/`, `.env`, `.env.*`, and `*.log`.

### Environment configuration (`env.example`)

This repository's `.harness/harness.toml` blocks `.env*` and `**/.env*` under `blocked_paths`.
This spec uses `env.example` (no leading dot) so developers can copy it to `.env` without modifying `blocked_paths`.

Variables documented in `env.example`:

- `NODE_ENV=development`
- `PORT=3001`
- `CORS_ORIGINS=http://localhost:5173`
- `VITE_API_URL=http://localhost:3001`

No real secrets, tokens, or keys appear in `env.example`.

## Data and API Contracts

### Shared contract (`packages/shared/src/index.ts`)

```ts
export interface HealthResponse {
  status: 'ok';
}

export interface ErrorResponse {
  error: string;
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    (value as { status: unknown }).status === 'ok'
  );
}
```

Package exports map `.` to `./dist/index.js` and types to `./dist/index.d.ts`.

### Startup config (`apps/api/src/config.ts`)

```ts
export interface AppConfig {
  nodeEnv: string;
  port: number;
  corsOrigins: string[];
}

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig;
```

Validation rules:

- `nodeEnv`: `env.NODE_ENV ?? 'development'`.
- `port`: defaults to `3001` when unset or empty. Rejects non-integer strings and values outside `1`–`65535` by throwing `Error('Invalid PORT: expected integer between 1 and 65535')`.
- `corsOrigins`: defaults to `http://localhost:5173` when unset or empty. Splits on `,`, trims each entry, and drops empty entries only if at least one valid entry remains.
  - Rejects an empty resulting list.
  - Rejects `*` when `nodeEnv === 'production'`.
  - Parses each entry with `new URL(entry)` and requires `http:` or `https:` protocol, storing `url.origin`.
  - Throws `Error` with a clear message on the first invalid origin. Do not log unrelated environment variables.

### HTTP API (`apps/api/src/app.ts`)

`createApp(config: AppConfig): Express` configures:

- `app.disable('x-powered-by')`.
- `cors()` middleware:
  - Allows requests with no `Origin` header (for example, curl or health probes).
  - Allows requests whose `Origin` matches an entry in `config.corsOrigins`.
  - Omits CORS allow headers for disallowed origins.
- `GET /health`: returns HTTP `200` with JSON `{ "status": "ok" }` (`HealthResponse`).
- Not-found handler (after routes): returns HTTP `404` with JSON `{ "error": "Not Found" }` (`ErrorResponse`).
- Error handler (4-argument Express middleware): returns HTTP `500` with JSON `{ "error": "Internal Server Error" }` (`ErrorResponse`). Never includes `stack`, raw error messages, or environment values in the response body.

### Server lifecycle (`apps/api/src/server.ts`)

- Exports `attachGracefulShutdown(server: Server, exit?: (code: number) => void): void`.
- Calls `parseConfig(process.env)` on startup. On validation failure, writes the error message to `stderr` and exits with code `1`.
- Starts listening on `config.port` via `createApp(config).listen(config.port)`.
- Registers `SIGINT` and `SIGTERM` listeners that run an idempotent shutdown:
  - Calls `server.close(() => exit(0))`.
  - Starts an unref'd `10_000` ms fallback timer that calls `exit(1)` if keep-alive connections prevent close.
- `shortcut: dev mode builds packages/shared once before watching apps, switch to tsc --watch when shared types change frequently`.

### Web client (`apps/web/src/App.tsx`)

- Reads API base URL from `import.meta.env.VITE_API_URL ?? 'http://localhost:3001'` and removes any trailing slash.
- On mount, sends `GET ${apiUrl}/health` using `fetch` with an `AbortController` (5-second timeout and abort on unmount).
- Tracks three states:
  - `loading`: displays status text while request is in flight.
  - `connected`: entered only when `response.ok` and `isHealthResponse(body)` return `true`.
  - `unreachable`: entered on network error, abort/timeout, non-2xx status, invalid JSON, or payload failing `isHealthResponse`.
- Renders the state inside an accessible element with `role="status"` and never throws an unhandled rejection.

## Zero-PII and Security Rules

- No authentication, user accounts, database, or personal data collection exist in Milestone 1.
- Never log secrets, `authorization` headers, tokens, cookies, or any field listed in `.harness/harness.toml` `sensitive_fields`.
- Never read, create, or commit real `.env*` files, keys, or certificates.
- Express disables `x-powered-by`.
- Express enforces an explicit CORS allowlist loaded from `CORS_ORIGINS` and forbids `*` when `NODE_ENV=production`.
- Express returns only fixed messages (`Not Found`, `Internal Server Error`) on `404`/`500` responses; never return stack traces or internal config.
- `apps/web` validates the `/health` response with `isHealthResponse` before trusting it and renders no raw server error text.

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| Workspace install (FR-1, AC-1) | `npm install` | Exits `0` and generates `package-lock.json` |
| Turborepo build (FR-1, FR-2, AC-2) | `npm run build` | Builds `packages/shared`, `apps/api`, `apps/web` with exit `0` |
| Typecheck (AC-3) | `npm run typecheck` | Passes strict TS across all workspaces with exit `0` |
| Lint and format (AC-3) | `npm run lint && npm run format:check` | Passes ESLint and Prettier with exit `0` |
| Startup env validation (FM-1, AC-4) | Vitest tests for `parseConfig` in `apps/api/src/api.test.ts` | Rejects `PORT` `0`, `70000`, `abc`, `3.14`; rejects invalid CORS URLs, non-http(s) schemes, and `*` in production |
| API health & CORS (FR-3, FR-5, AC-4) | Vitest tests calling `createApp` via `server.listen(0)` + `fetch` | `GET /health` returns `200` `{ status: "ok" }`, omits `x-powered-by`, sets CORS header only for allowed origins |
| API error handling (FM-4, FM-5, AC-4) | Vitest tests in `apps/api/src/api.test.ts` | Unknown route returns `404` `{ error: "Not Found" }`; thrown error returns `500` `{ error: "Internal Server Error" }`; neither includes `stack` |
| Graceful shutdown (FM-2, AC-5) | Vitest test for `attachGracefulShutdown` with real `http.Server` | Calling the signal handler invokes `server.close` and exits `0` once |
| Web health states (FR-4, FM-3, AC-4) | Vitest + Testing Library tests in `apps/web/src/App.test.tsx` | Renders loading, connected on valid `200`, and unreachable on network error, non-2xx, or invalid payload |
| Security hygiene (AC-6) | `git status` | No `.env`, secret, key, or PII files present |

## Harness Constraints and Notes

- **`[minimal-diff]` limit**: `.harness/harness.toml` sets `max_files = 6` and `max_lines = 250`. This spec lists 24 files across root and four directories. Plan implementation in `plan.md` across small batches, or temporarily adjust `[skills.minimal_diff]` for Milestone 1 before running `/tdd-feature`.
- **Dependency installation**: Exact patch versions for `turbo`, `typescript`, `vite`, `react`, `express`, `cors`, `vitest`, `eslint`, and `prettier` resolve during `npm install` (not verified against the npm registry during spec authoring). Use current compatible majors (`express` v5, `react` v19, `vite` v6+, `vitest` v3+, `eslint` v9, `turbo` v2, `typescript` v5).
- **Root `package-lock.json`**: Exempted by `exempt_paths` in `.harness/harness.toml`, so it is not listed under `## Target Files`.
