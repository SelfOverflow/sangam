---
status: completed
---
# Requirements: Project setup

## Context

This project is a real-time collaborative video player that plays user-provided YouTube links.
Milestone 1 sets up the TypeScript monorepo foundation with React, Express.js, npm workspaces, and Turborepo.
The repository currently contains only harness configuration and empty spec stubs.
Local runtime versions verified during discovery: Node `v26.13.0` and npm `11.20.0`.

## Actors

- **Developer**: Clones the repository, installs dependencies, runs dev servers, builds, lints, formats, and runs tests via root commands.
- **Anonymous user**: Loads the web app in a browser with no account, login, or persistent identity.

## In Scope

1. Configure npm workspaces with these top-level directories:
   - `apps/web`: React + TypeScript frontend bundled with Vite.
   - `apps/api`: Express.js + TypeScript backend API.
   - `packages/shared`: Shared TypeScript package (for example, shared health response type and validation helpers used across `apps/web` and `apps/api`).
   - `infra`: Reserved workspace directory for future infrastructure files (minimal placeholder only in Milestone 1).
2. Configure Turborepo (`turbo.json`) to orchestrate workspace tasks (`dev`, `build`, `test`, `lint`, `typecheck`).
3. Provide a single `GET /health` endpoint in `apps/api` returning structured JSON status.
4. Provide a minimal React UI in `apps/web` that calls `GET /health` and displays API reachability state.
5. Configure shared tooling:
   - TypeScript strict configuration across workspaces.
   - Vitest for automated tests.
   - ESLint (flat config) for linting.
   - Prettier for code formatting.
6. Provide example environment variable documentation without real secrets.
7. Ensure root `.gitignore` excludes `node_modules`, build outputs (`dist`), `.turbo`, coverage, and local `.env` files.

## Out of Scope

- WebSocket or Socket.IO real-time sync.
- YouTube URL parsing, validation, or iframe embed.
- Rooms, playlists, playback controls, or ephemeral display names.
- User authentication, authorization, sessions, or user accounts.
- Database, Redis, or persistent storage.
- Dockerfiles, docker-compose, Terraform, or CI/CD pipelines inside `infra` (directory placeholder only).

## Functional Requirements

- **FR-1 (Monorepo & Turborepo)**: Root `package.json` declares npm workspaces and delegates `dev`, `build`, `test`, `lint`, and `typecheck` tasks through Turborepo.
- **FR-2 (Shared package)**: `packages/shared` builds cleanly and exports a shared health-check response contract consumed by both `apps/api` and `apps/web`.
- **FR-3 (API health endpoint)**: `apps/api` exposes `GET /health` and returns HTTP `200` with structured JSON (for example, `{ status: "ok" }`).
- **FR-4 (Web health view)**: `apps/web` fetches `GET /health` from the configured API base URL and displays a clear loading, connected, or unreachable status.
- **FR-5 (CORS allowlist)**: `apps/api` applies a CORS allowlist loaded from environment variables instead of a wildcard origin in production.
- **FR-6 (Environment example)**: Provide documented defaults for `PORT`, CORS allowed origin(s), and `VITE_API_URL` without committing real secrets or local `.env` files.

## Failure Modes and Edge Cases

- **FM-1 (Invalid startup config)**: `apps/api` validates required/configured environment variables at startup. It fails fast with a non-zero exit code and a clear error message if `PORT` is not a valid port number (`1`–`65535`) or if a CORS origin is invalid.
- **FM-2 (Graceful shutdown)**: `apps/api` handles `SIGINT` and `SIGTERM` by closing the HTTP server cleanly and stopping acceptance of new connections before exit.
- **FM-3 (Unreachable API)**: When `GET /health` fails (network error, timeout, CORS rejection, or non-2xx response), `apps/web` displays a clear unreachable-API state and does not render an unhandled crash.
- **FM-4 (Unknown API routes)**: Requests to unknown routes on `apps/api` return HTTP `404` with structured JSON (for example, `{ error: "Not Found" }`) and never leak stack traces.
- **FM-5 (Unexpected API errors)**: Unhandled errors in Express middleware return HTTP `500` with structured JSON and never leak stack traces or raw environment values to clients.

## Security and PII Boundaries

- No authentication, user accounts, database, or personal data collection exist in Milestone 1.
- Never log secrets, authorization headers, tokens, or raw PII (respect `sensitive_fields` in `.harness/harness.toml`).
- Never read, commit, or print real `.env*` files, keys, or secrets.
- Configure CORS via an explicit allowlist from environment configuration.
- Disable `x-powered-by` header on Express and never return stack traces in HTTP error responses.

## Non-Functional Requirements

- All workspace builds, typechecks, lint checks, and tests run cleanly from the repository root via npm/Turborepo.
- Pre-commit checks defined in `.harness/harness.toml` (`run_lint = true`, `run_tests = true`) must pass on the scaffolded repository.
- Keep diffs minimal and avoid unused abstractions, boilerplate, or speculative dependencies.

## Acceptance Criteria

1. `npm install` succeeds cleanly using npm workspaces.
2. `npm run build` builds `packages/shared`, `apps/api`, and `apps/web` via Turborepo with exit code `0`.
3. `npm run typecheck` and `npm run lint` pass across all workspaces with exit code `0`.
4. `npm run test` runs Vitest and passes tests covering:
   - `GET /health` returning HTTP `200` with expected JSON.
   - Unknown API route returning HTTP `404` JSON without stack traces.
   - Startup env validation rejecting invalid `PORT` and invalid CORS origin.
   - Web app rendering connected state on success and unreachable-API state on fetch failure.
5. `apps/api` closes gracefully when sent `SIGINT` or `SIGTERM`.
6. No real `.env`, secret, or PII files exist in git status.

## Risks and Notes for Spec Phase

- **Minimal-diff limit**: `.harness/harness.toml` sets `max_files = 6` and `max_lines = 250`. A Turborepo monorepo scaffold (`apps/web`, `apps/api`, `packages/shared`, `infra`, configs, tests) will exceed both limits unless we update the limit or split Milestone 1 into smaller scoped batches in `spec.md`.
- **Blocked `.env*` glob**: `.harness/harness.toml` lists `.env*` and `**/.env*` under `blocked_paths`. The agent cannot read or write `.env.example` directly while that glob blocks it; decide in `spec.md` whether to name the template `env.example` or update `blocked_paths` to allow `.env.example`.
- **`infra` placeholder**: Because Milestone 1 is scaffold-only, `infra` should contain only a minimal placeholder (for example, `infra/README.md`) rather than unused Docker or CI configs.
- **Node version**: Local environment runs Node `v26.13.0`; pin compatible `engines` and `@types/node` versions in `spec.md`.
