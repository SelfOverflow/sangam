# Sangam

Real-time collaborative YouTube video player.

Milestone 1 sets up the TypeScript monorepo using npm workspaces and Turborepo, with a React + Vite frontend (`apps/web`), an Express.js API (`apps/api`), and a shared types package (`packages/shared`).

## Workspace Layout

- `apps/web`: React + Vite frontend that checks `GET /health` on the API and displays connection status.
- `apps/api`: Express.js API exposing `GET /health` with startup env validation, CORS allowlist, JSON `404`/`500` errors, and graceful `SIGINT`/`SIGTERM` shutdown.
- `packages/shared`: Shared `HealthResponse`, `ErrorResponse`, and `isHealthResponse` exports.
- `infra/`: Reserved placeholder for future deployment files.

## Prerequisites

- Node.js `>=20` (developed with Node `v26.13.0`).
- npm `11.20.0`.

## Setup

Install dependencies from the repository root:

```bash
npm install
```

Review [env.example](env.example) for supported environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | Environment mode (`production` forbids wildcard `*` CORS origins). |
| `PORT` | `3001` | API server port (`1`–`65535`). |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated list of allowed `http:`/`https:` origins. |
| `VITE_API_URL` | `http://localhost:3001` | Base URL the web app calls for `GET /health`. |

Do not commit local `.env` files or secrets. The API reads `process.env` directly and does not load `.env` automatically; export variables in your shell or pass `--env-file=.env` when starting Node.

## Development

Start all workspaces together from the repository root:

```bash
npm run dev
```

Turborepo builds `packages/shared` first, then starts all three watchers together:

- `packages/shared`: watches `src/` with `tsc --watch --preserveWatchOutput`.
- `apps/api`: watches `src/server.ts` with `tsx`.
- `apps/web`: starts the Vite dev server (default `http://localhost:5173`).

## Scripts

Run these commands from the repository root:

| Command | Action |
| --- | --- |
| `npm run dev` | Build `packages/shared`, then run `shared`, `api`, and `web` watchers together via Turborepo. |
| `npm run build` | Build `packages/shared`, `apps/api` (`dist/server.js`), and `apps/web` (`dist/`). |
| `npm start` | Build all workspaces, then run the compiled API and web preview (`http://localhost:5173`) together via Turborepo. |
| `npm run typecheck` | Run strict `tsc --noEmit` across all workspaces. |
| `npm run lint` | Run ESLint across workspace `src/` directories. |
| `npm run test` | Run Vitest suites across all workspaces. |
| `npm run format` | Format code and config files with Prettier (skips `.md`, `.harness/**`, and `package-lock.json`). |
| `npm run format:check` | Check Prettier formatting on code and config files. |

## Production Build and Start

Build and run both `apps/api` and `apps/web` together:

```bash
npm start
```

Or run the compiled API alone after building:

```bash
npm run build
npm run start --workspace=@sangam/api
```

Note: `npm start` runs `vite preview --port 5173 --strictPort` so the default `CORS_ORIGINS=http://localhost:5173` matches. `vite preview` is a local preview server, not a production static file server.

Check the API health endpoint:

```bash
curl http://localhost:3001/health
```

Expected response:

```json
{ "status": "ok" }
```

## Checks and Root Config Lint

Run ESLint on the root config file directly if you edit it:

```bash
npx eslint eslint.config.js
```

Note: `apps/api` uses extensionless relative imports compiled with `esbuild` (`moduleResolution: "bundler"`). `packages/shared` compiles with `tsc` (`NodeNext`) so it emits declaration files alongside JavaScript.
