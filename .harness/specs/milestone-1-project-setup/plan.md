---
status: completed
---
# Implementation Plan: Project setup

## Rules for Every Milestone

- Modify at most 2 files per milestone.
- Run Red first: execute a failing test (for logic) or a failing check (for config/scaffold) before writing code.
- Implement the minimum code to pass Green, then run all active checks before moving on.
- Active checks accumulate as workspaces land:
  - Always: `git status` shows no `.env*`, secret, key, or PII files.
  - From Milestone 3 onward: `npm run build && npm run typecheck && npm run lint && npm run test`.
  - From Milestone 4 onward: `npx eslint .` on touched JS/TS files and `npm run format:check`.
- Commit each milestone separately so every diff stays within `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Root `package-lock.json` is exempted by `.harness/harness.toml` `exempt_paths` and does not count against the 2-file milestone limit.

## Milestones

### Milestone 1: Ignore rules and Prettier config

**Files (2):** `.gitignore`, `.prettierrc.json`

- **Red**: Confirm `test -f .gitignore && test -f .prettierrc.json` exits non-zero.
- **Green**:
  - Create `.gitignore` excluding `node_modules/`, `dist/`, `.turbo/`, `coverage/`, `.env`, `.env.*`, and `*.log`.
  - Create `.prettierrc.json` with standard Prettier defaults and no extra plugins.
- **Refactor**: None.
- **Checks**: `test -f .gitignore && test -f .prettierrc.json`, `git status` clean of secrets.

### Milestone 2: Example env file and infra placeholder

**Files (2):** `env.example`, `infra/README.md`

- **Red**: Confirm `test -f env.example && test -f infra/README.md` exits non-zero.
- **Green**:
  - Create `env.example` documenting `NODE_ENV=development`, `PORT=3001`, `CORS_ORIGINS=http://localhost:5173`, and `VITE_API_URL=http://localhost:3001` with no secrets.
  - Create `infra/README.md` noting that Milestone 1 reserves `infra/` for future deployment files.
- **Refactor**: None.
- **Checks**: Confirm `env.example` contains no secret values and `git status` shows no `.env*` files.

### Milestone 3: Root workspace manifest and Turborepo pipeline

**Files (2):** `package.json`, `turbo.json`

- **Red**: Confirm `npm run build` fails because no root `package.json` exists.
- **Green**:
  - Create `package.json` with `"workspaces": ["apps/*", "packages/*"]`, `"engines": { "node": ">=20" }`, root scripts (`dev`, `build`, `typecheck`, `lint`, `test`, `format`, `format:check` scoped per `spec.md` so Prettier skips `.md` files, `.harness/**`, and `package-lock.json`), and devDependencies (`turbo`, `typescript`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `prettier`).
  - Create `turbo.json` defining `build`, `typecheck`, `test`, `lint`, and `dev` tasks per `spec.md`.
  - Run `npm install` (generates `package-lock.json`).
- **Refactor**: None.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 4: Base TypeScript config and ESLint flat config

**Files (2):** `tsconfig.base.json`, `eslint.config.js`

- **Red**: Confirm `npx eslint .` fails because `eslint.config.js` is missing.
- **Green**:
  - Create `tsconfig.base.json` with `strict: true`, `noUncheckedIndexedAccess: true`, `skipLibCheck: true`, `esModuleInterop: true`, `forceConsistentCasingInFileNames: true`, and `resolveJsonModule: true`.
  - Create `eslint.config.js` (ESLint 9 flat config) applying `@eslint/js` recommended, `typescript-eslint` recommended, and `eslint-plugin-react-hooks` for `apps/web`, ignoring `**/dist/**`, `**/node_modules/**`, `**/.turbo/**`, and `**/coverage/**`.
- **Refactor**: None.
- **Checks**: `npx eslint eslint.config.js`, `npm run format:check`, and `npm run build && npm run typecheck && npm run lint && npm run test` pass.

### Milestone 5: Shared package types and TypeScript config

**Files (2):** `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`

- **Red**: Confirm `npx tsc -p packages/shared/tsconfig.json --noEmit` fails because the config and source do not exist.
- **Green**:
  - Create `packages/shared/tsconfig.json` extending `../../tsconfig.base.json` with `outDir: "dist"`, `rootDir: "src"`, `declaration: true`, `module: "NodeNext"`, and `moduleResolution: "NodeNext"`.
  - Create `packages/shared/src/index.ts` exporting `HealthResponse`, `ErrorResponse`, and `isHealthResponse`.
- **Refactor**: None.
- **Checks**: `npx tsc -p packages/shared/tsconfig.json --noEmit`, `npx eslint packages/shared/src`, `npm run format:check`, and root Turbo checks pass.

### Milestone 6: Shared package manifest

**Files (1):** `packages/shared/package.json`

- **Red**: Confirm `npm run build --workspace=@sangam/shared` fails because the workspace is missing.
- **Green**:
  - Create `packages/shared/package.json` with `"name": "@sangam/shared"`, `"type": "module"`, `"exports"` pointing to `./dist/index.js` and `./dist/index.d.ts`, and scripts `build`, `typecheck`, `lint`, and `test` (`vitest run --passWithNoTests`).
  - Run `npm install` to link the workspace.
- **Refactor**: None.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 7: API startup config validation (TDD)

**Files (2):** `apps/api/src/api.test.ts`, `apps/api/src/config.ts`

- **Red**: Create `apps/api/src/api.test.ts` testing `parseConfig`: default values, valid custom `PORT` and multi-origin `CORS_ORIGINS`, invalid `PORT` (`0`, `70000`, `abc`, `3.14`), empty origin list, invalid URL, non-`http:`/`https:` scheme, and `*` rejected when `NODE_ENV === 'production'`. Run `npx vitest run apps/api/src/api.test.ts` and verify failure.
- **Green**: Create `apps/api/src/config.ts` exporting `AppConfig` and `parseConfig` per `spec.md`. Re-run Vitest and verify pass.
- **Refactor**: Keep error messages clear without dumping unrelated environment variables.
- **Checks**: `npx vitest run apps/api/src/api.test.ts`, `npx eslint apps/api/src`, `npm run format:check`, and root Turbo checks pass.

### Milestone 8: API TypeScript config and package manifest

**Files (2):** `apps/api/tsconfig.json`, `apps/api/package.json`

- **Red**: Confirm `npm run build --workspace=@sangam/api` fails because the workspace is missing.
- **Green**:
  - Create `apps/api/tsconfig.json` extending `../../tsconfig.base.json` with `noEmit: true`, `module: "ESNext"`, and `moduleResolution: "bundler"` (with `@types/node` so `tsc --noEmit` typechecks all API files).
  - Create `apps/api/package.json` (`"name": "@sangam/api"`, `"type": "module"`, deps: `@sangam/shared`, `cors`, `express`; devDeps: `@types/cors`, `@types/express`, `@types/node`, `esbuild`, `tsx`, `vitest`; scripts: `dev`, `build` via `esbuild src/server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/server.js`, `start`, `typecheck` via `tsc --noEmit`, `lint`, `test`).
  - Run `npm install`.
- **Refactor**: None.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass (now runs `parseConfig` tests through Turbo).

### Milestone 9: Express app, health route, CORS, and error handlers (TDD)

**Files (2):** `apps/api/src/api.test.ts`, `apps/api/src/app.ts`

- **Red**: Add Vitest tests to `apps/api/src/api.test.ts` using `server.listen(0)` and `fetch` for:
  - `GET /health` returns `200` `{ status: 'ok' }` and omits `x-powered-by`.
  - Allowed `Origin` receives matching CORS header; disallowed `Origin` omits it; no `Origin` succeeds.
  - Unknown route returns `404` `{ error: 'Not Found' }` with no `stack` field.
  - Error-throwing route returns `500` `{ error: 'Internal Server Error' }` with no `stack` field.
  Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/app.ts` exporting `createApp(config: AppConfig)` with `x-powered-by` disabled, CORS allowlist, `GET /health`, JSON `404` handler, and JSON `500` error handler. Use extensionless relative import for `./config`.
- **Refactor**: Ensure no headers, tokens, or stack traces are logged or returned.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 10: API server entrypoint and graceful shutdown (TDD)

**Files (2):** `apps/api/src/api.test.ts`, `apps/api/src/server.ts`

- **Red**: Add a Vitest test to `apps/api/src/api.test.ts` for `attachGracefulShutdown` with a real `http.Server` and injected `exit` spy verifying repeated `SIGINT`/`SIGTERM` triggers close the server and call `exit(0)` once. Run `npm run test --workspace=@sangam/api` and verify failure.
- **Green**: Create `apps/api/src/server.ts` exporting `attachGracefulShutdown` (idempotent shutdown with unref'd `10_000` ms fallback timer calling `exit(1)`). Guard startup execution with an entrypoint check (`import.meta.url === pathToFileURL(process.argv[1]).href`) so importing in tests does not bind a port. Call `parseConfig(process.env)` and exit `1` with stderr message on error.
- **Refactor**: Add the one-line `shortcut:` comment from `spec.md` for dev-mode `packages/shared` builds if helpful, or keep it in `turbo.json` docs.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 11: Web Vite config and TypeScript config

**Files (2):** `apps/web/vite.config.ts`, `apps/web/tsconfig.json`

- **Red**: Confirm `test -f apps/web/vite.config.ts && test -f apps/web/tsconfig.json` exits non-zero.
- **Green**:
  - Create `apps/web/vite.config.ts` with `@vitejs/plugin-react` and Vitest `environment: 'jsdom'`.
  - Create `apps/web/tsconfig.json` extending `../../tsconfig.base.json` with `jsx: "react-jsx"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `types: ["vite/client"]`, and `noEmit: true`.
- **Refactor**: None.
- **Checks**: `npm run format:check` and root Turbo checks pass.

### Milestone 12: Web HTML shell and minimal root mount

**Files (2):** `apps/web/index.html`, `apps/web/src/main.tsx`

- **Red**: Confirm `test -f apps/web/index.html && test -f apps/web/src/main.tsx` exits non-zero.
- **Green**:
  - Create `apps/web/index.html` mounting `#root` and loading `/src/main.tsx`.
  - Create `apps/web/src/main.tsx` rendering a minimal `<main><h1>Sangam</h1></main>` placeholder inside `<StrictMode>` so the first Vite build succeeds before `App.tsx` lands in Milestone 14.
- **Refactor**: None.
- **Checks**: `npm run format:check` and root Turbo checks pass.

### Milestone 13: Web package manifest

**Files (1):** `apps/web/package.json`

- **Red**: Confirm `npm run build --workspace=@sangam/web` fails because the workspace is missing.
- **Green**:
  - Create `apps/web/package.json` (`"name": "@sangam/web"`, `"type": "module"`, deps: `@sangam/shared`, `react`, `react-dom`; devDeps: `@testing-library/react`, `@types/react`, `@types/react-dom`, `@vitejs/plugin-react`, `jsdom`, `vite`, `vitest`; scripts: `dev`, `build`, `typecheck`, `lint`, `test` using `vitest run --passWithNoTests`).
  - Run `npm install`.
- **Refactor**: None.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 14: Web health-check component (TDD)

**Files (2):** `apps/web/src/App.test.tsx`, `apps/web/src/App.tsx`

- **Red**: Create `apps/web/src/App.test.tsx` mocking `globalThis.fetch` and asserting `role="status"` output for:
  - Loading state while the fetch promise is pending.
  - Connected state on HTTP `200` with `{ status: 'ok' }`.
  - Unreachable state on network rejection, non-2xx status, invalid JSON, and payload failing `isHealthResponse`.
  Run `npm run test --workspace=@sangam/web` and verify failure (`./App` missing).
- **Green**: Create `apps/web/src/App.tsx` reading `import.meta.env.VITE_API_URL ?? 'http://localhost:3001'`, trimming trailing slashes, fetching `${apiUrl}/health` with `AbortController` (5-second timeout and unmount abort), validating with `isHealthResponse`, and rendering accessible `role="status"` text.
- **Refactor**: Confirm no unhandled promise rejections or raw server error text reach the DOM.
- **Checks**: `npm run build && npm run typecheck && npm run lint && npm run test && npm run format:check` pass.

### Milestone 15: Wire App into web entrypoint and final check

**Files (1):** `apps/web/src/main.tsx`

- **Red**: Confirm `apps/web/src/main.tsx` does not import or render `App`.
- **Green**: Update `apps/web/src/main.tsx` to import and render `<App />` inside `<StrictMode>`.
- **Refactor**: None.
- **Checks**:
  - `npm run build` exits `0` across all workspaces.
  - `npm run typecheck` exits `0`.
  - `npm run lint` exits `0`.
  - `npm run test` exits `0` (all API and web Vitest suites pass).
  - `npm run format:check` exits `0` (scoped away from `.md` files, `.harness/**`, and `package-lock.json`).
  - `git status` shows no `.env*`, secret, key, or PII files.

## Notes and Risks

- **Scoped Prettier scripts**: `npm run format` and `npm run format:check` use explicit patterns with `--no-error-on-unmatched-pattern` so `.md` files, `.harness/**`, `.claude/**`, `.gemini/**`, `.agents/**`, and `package-lock.json` are excluded without adding `.prettierignore`. Confirm Prettier ignores missing explicit filenames (`tsconfig.base.json`, `eslint.config.js`) in Milestone 3.
- **Dependency versions**: Exact package patch versions resolve during `npm install` in Milestones 3, 8, and 13. Use compatible majors (`express` v5, `react` v19, `vite` v6+, `vitest` v3+, `eslint` v9, `turbo` v2, `typescript` v5).
- **Pre-condition for implementation**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve them before running `/tdd-feature` because `.harness/harness.toml` sets `require_approved_spec = true`.
