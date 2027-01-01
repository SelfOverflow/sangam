# Sangam

Real-time collaborative YouTube video player.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the target AWS serverless architecture, schema, security rules, and engineering workflow.

## Workspace Layout

- `apps/web`: React + TypeScript + Vite frontend that calls `GET /health` and displays connection status.
- `apps/api`: AWS Lambda handlers (`src/http/health.ts`) targeting `nodejs24.x`, bundled with `esbuild` to `dist/http/health.cjs`, plus a `pino` logger (`src/logger.ts`) that redacts sensitive fields.
- `packages/shared`: Pure TypeScript + Zod contracts (`HealthResponseSchema`, `ErrorResponseSchema`, `isHealthResponse`).
- `infra/`: Reserved placeholder for future Terraform configs (`ap-south-1`).

## Prerequisites

- Node.js `>=24` (matches Lambda `nodejs24.x`; `@types/node` is pinned to `^24.19.5`).
- npm `11.20.0`.

## Setup

Install dependencies from the repository root:

```bash
npm install
```

Environment variables currently read by the code:

| Variable | Default | Used by |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:3001` | `apps/web` base URL for `GET /health`. |
| `LOG_LEVEL` | `info` | `apps/api/src/logger.ts` (`pino` log level). |

Do not commit local `.env` files or secrets. Note: [env.example](env.example) still lists `PORT` and `CORS_ORIGINS` from the earlier Express scaffold; remove or update those when adding API Gateway configuration.

## Development

Run all active watchers together from the repository root:

```bash
npm run dev
```

Turborepo builds `packages/shared` first, then starts:

- `packages/shared`: watches `src/` with `tsc --watch --preserveWatchOutput`.
- `apps/web`: starts the Vite dev server (default `http://localhost:5173`).

`apps/api` contains AWS Lambda handlers rather than a persistent HTTP server, so it is built and tested rather than started in `npm run dev`. Until an API Gateway endpoint or local Lambda runner is configured, `apps/web` will show `API unreachable` unless `VITE_API_URL` points at a live endpoint.

## Scripts

Run these commands from the repository root:

| Command | Action |
| --- | --- |
| `npm run dev` | Build `packages/shared`, then watch `packages/shared` and `apps/web` via Turborepo. |
| `npm run build` | Build `packages/shared`, `apps/api` (`dist/http/health.cjs` targeting `node24`), and `apps/web` (`dist/`). |
| `npm start` | Build all workspaces, then serve `apps/web` locally with `vite preview --port 5173 --strictPort`. |
| `npm run typecheck` | Run strict `tsc --noEmit` across all workspaces. |
| `npm run lint` | Run ESLint across workspace `src/` directories. |
| `npm run test` | Run Vitest suites across all workspaces. |
| `npm run format` | Format code and config files with Prettier (skips `.md`, `.harness/**`, and `package-lock.json`). |
| `npm run format:check` | Check Prettier formatting on code and config files. |

## Smoke-Testing the Bundled Lambda Handler

Build and invoke the bundled `GET /health` Lambda artifact directly with Node:

```bash
npm run build
node -e "require('./apps/api/dist/http/health.cjs').handler().then(console.log)"
```

Expected output:

```js
{
  statusCode: 200,
  headers: {
    'content-type': 'application/json',
    'x-content-type-options': 'nosniff'
  },
  body: '{"status":"ok"}'
}
```

## Root Config Lint

Run ESLint directly on the root config file if you edit it:

```bash
npx eslint eslint.config.js
```

Note: `apps/api` uses extensionless relative imports bundled with `esbuild` (`moduleResolution: "bundler"`). `packages/shared` compiles with `tsc` (`NodeNext`) to emit declaration files alongside JavaScript.
