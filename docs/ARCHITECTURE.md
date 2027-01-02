# Sangam — Architecture Anchor

This document is the single source of truth for the architecture, constraints, data model, security rules, and engineering workflow of **Sangam**. Every human engineer and AI coding agent working in this repository must follow these decisions.

---

## 1. System Overview

**Sangam** is a synchronized YouTube watch-party web application with live chat, video queuing, and revokable invite links.

* **Current Deployment Target:** Fully serverless, near-$0/month personal deployment for **3–4 users** in AWS **`ap-south-1` (Mumbai)**.
* **Long-Term Scale Path:** Clean domain boundaries allow future migration to a 1M concurrent user architecture (EC2 WebSocket gateways, Redis Sharded Pub/Sub, batched chat broadcast, RDS + sharded DynamoDB) without rewriting core business logic.

---

## 2. Tech Stack & Monorepo Structure

* **Monorepo:** npm workspaces (TypeScript)
* **Frontend:** React + TypeScript + Vite (`apps/web`)
* **Backend:** AWS Lambda on **`nodejs24.x` (ARM64)** (`apps/api`)
* **Shared Logic:** Pure TypeScript + Zod (`packages/shared`)
* **Auth / IAM:** Auth0 Free Tier (external login, MFA, JWT issuance)
* **Database:** Amazon DynamoDB (`SangamTable`, On-Demand billing)
* **Infrastructure:** Terraform (`infra/`)
* **CI/CD:** GitHub Actions (`.github/workflows/`) with AWS OIDC
* **Testing:** Vitest, React Testing Library, `aws-sdk-client-mock`, Playwright

Directory layout:

```text
sangam/
├── apps/
│   ├── web/                 # React + TS + Vite frontend (S3 + CloudFront)
│   └── api/                 # Lambda handlers: http/ and ws/
├── packages/
│   └── shared/              # YouTube URL parser, sync math, fractional indexing, Zod schemas
├── infra/                   # Terraform configs (ap-south-1)
├── tests/e2e/               # Playwright smoke tests
├── .github/workflows/       # ci.yml & deploy.yml
├── docs/
│   └── ARCHITECTURE.md      # This document
└── package.json             # Workspace root
```

---

## 3. AWS Serverless Infrastructure (`ap-south-1`)

Every service scales to zero when idle. Do not introduce idle-cost resources (NAT Gateways, RDS, ElastiCache, or Load Balancers) into `infra/`.

| Layer | Service | Key Configuration |
| :--- | :--- | :--- |
| **Static Hosting** | S3 + CloudFront (OAC) | Private S3 bucket; CSP allowing `youtube.com` / `youtube-nocookie.com`; HSTS; `X-Frame-Options: DENY`; `X-Content-Type-Options: nosniff`. |
| **HTTP API** | API Gateway HTTP API | Default stage throttling: `20 req/s` rate limit, `50` burst. |
| **WebSocket API** | API Gateway WebSocket API | Route selection expression: `$request.body.action`. |
| **Compute** | AWS Lambda (`nodejs24.x`, ARM64) | Async/await handlers; no VPC / no NAT Gateway (uses AWS public TLS endpoints to avoid idle costs). |
| **Database** | DynamoDB (`SangamTable`) | `PAY_PER_REQUEST`, `PK` (S), `SK` (S), TTL attribute `expiresAt` (N). |
| **Observability** | CloudWatch Logs | `retention_in_days = 7` on every Lambda log group. |
| **Cost Guardrail** | AWS Budgets | `$5/month` billing alert. |

---

## 4. Single-Table DynamoDB Schema (`SangamTable`)

* **Primary Key:** `PK` (String) | `SK` (String)
* **TTL Attribute:** `expiresAt` (Unix epoch seconds — DynamoDB automatically deletes expired items at no extra write cost)

| Entity | `PK` | `SK` | Key Attributes |
| :--- | :--- | :--- | :--- |
| **Channel Meta** | `CHAN#<channelId>` | `META` | `creatorId`, `title`, `hostOnly`, `permanentChat`, `videoId`, `state` (`PLAYING`/`PAUSED`), `positionSec`, `updatedAt`, `activeInviteHash` *(optional)* |
| **Channel Member** | `CHAN#<channelId>` | `MEMBER#<userId>` | `role` (`HOST`/`MOD`/`VIEWER`), `joinedAtMs` |
| **Queue Item** | `CHAN#<channelId>` | `QUEUE#<videoId>` | `position` (fractional number, e.g. `1000`, `1500`, `2000`), `videoId`, `title`, `addedBy` |
| **Active Socket** | `CHAN#<channelId>` | `CONN#<connectionId>` | `userId`, `role` (`HOST`/`MOD`/`VIEWER`), `expiresAt` (+24h safety cleanup) |
| **Socket Lookup** | `CONN#<connectionId>` | `META` | `channelId`, `userId`, `role`, `expiresAt` *(+24h safety cleanup; used on `$disconnect`)* |
| **Chat Message** | `CHAN#<channelId>` | `MSG#<timestampMs>#<msgId>` | `senderId`, `username`, `avatarUrl`, `text`, `expiresAt` *(+30 days if `permanentChat = false`; omitted if `true`)* |
| **Invite Link** | `INVITE#<tokenHash>` | `META` | `channelId`, `isActive` (`true`/`false`), `expiresAt` |
| **Rate Limit** | `RATE#<userId>` | `<action>#<windowStart>` | `count`, `expiresAt` (+10s window) |

---

## 5. API & WebSocket Contracts

### HTTP API Routes
* `POST /channels` — Creates a channel with `hostOnly` and `permanentChat` flags. Assigns creator as `HOST`.
* `GET /channels/:id/state` — Returns channel metadata, queue, and server-computed `currentPosition` for late joiners (creator or `MEMBER#<userId>` only; returns `404` otherwise).
* `POST /channels/:id/invites` — Generates a cryptographically random invite token; stores only its SHA-256 hash and atomically rotates any previous active invite so at most one invite is active per channel (`HOST` only).
* `DELETE /invites/:hash` — Marks `isActive = false` (`HOST` only).

### WebSocket Routes
* `$connect` — Validates Auth0 JWT from `Sec-WebSocket-Protocol` (never URL query strings). Rejects invalid tokens with HTTP `401`. Writes both `CONN#` records.
* `$disconnect` — Reads `CONN#<connectionId> | META` and deletes both `CONN#` rows.
* `sync` — Actions: `PLAY`, `PAUSE`, `SEEK`, `QUEUE_ADD`, `QUEUE_REMOVE`, `QUEUE_REORDER`, `QUEUE_CLEAR`. Updates `SangamTable` and broadcasts to all channel connections.
* `chat` — Action: `SEND_MESSAGE`. Writes durable `MSG#` row (with dynamic TTL) and broadcasts to all channel connections.

### Broadcast & Stale Connection Rule
Every fan-out uses `ApiGatewayManagementApi.postToConnection`. If AWS returns HTTP **`410 Gone`**, delete both stale `CONN#` rows immediately.

---

## 6. Playback Sync & Queue Rules

* **No Video Relay:** The backend does not stream video bytes. Clients embed the YouTube IFrame Player API using only the validated 11-character video ID.
* **Late-Joiner Formula (Server-Side):**

```ts
currentPosition = state === 'PLAYING'
  ? positionSec + (serverNowMs - updatedAtMs) / 1000
  : positionSec;
```

* **Drift Correction (Client-Side):** Compare local `player.getCurrentTime()` to expected server time. Seek only when absolute drift exceeds **`1.5 seconds`**.
* **Queue Reordering:** Use fractional indexing (`1000`, `2000` -> insert between at `1500`). Reordering updates only the moved row.
* **Solo Host Mode:** A single user (`HOST`) with zero other connections can use every feature (chat, play, pause, seek, queue).

---

## 7. Security, Privacy & RBAC Rules

1. **Zero PII in Storage & Logs:**
   * Map Auth0 `sub` to a SHA-256 hash and an internal random UUID (`userId`).
   * Channel members see only `username`, `avatarUrl`, and `userId`.
   * Use the structured logger (`apps/api/src/logger.ts` with `pino`) that automatically redacts: `email`, `name`, `ip`, `sourceIp`, `authorization`, `Sec-WebSocket-Protocol`, `token`, and `sub`.
   * CloudWatch log retention is set to `7` days on all Lambda log groups.
2. **Authorization (RBAC-Ready):**
   * Roles: `HOST`, `MOD`, `VIEWER`.
   * If `hostOnly === true`, restrict `PLAY`, `PAUSE`, `SEEK`, and all `QUEUE_*` actions to `HOST` (and future `MOD`).
   * Invite creation/revocation and channel settings are restricted to `HOST`.
3. **Input Validation:**
   * Parse YouTube URLs strictly via allowlist (`youtube.com`, `youtu.be`). Store only the 11-character ID matching `^[a-zA-Z0-9_-]{11}$`.
4. **Rate Limiting:**
   * Per-user DynamoDB counter: max **5 chat messages / 10s** and **10 sync events / 10s**.
5. **IAM Least Privilege:**
   * Lambda roles grant access only to `SangamTable` ARN and `execute-api:ManageConnections` for the WebSocket API.

---

## 8. Engineering Rules for Humans & AI Agents

* **Strict TDD:** Follow **Red -> Green -> Refactor** for every change. Write the failing test first.
* **Keep Diffs Minimal:** Modify only the files required for the active milestone.
* **Privacy Guardrails:** Do not add raw `console.log(event)` or log JWTs, headers, emails, or IPs.
* **No Idle-Cost Resources:** Do not introduce NAT Gateways, RDS, ElastiCache, or Load Balancers into `infra/`.
* **Shared Logic First:** Put validation schemas, URL parsers, and sync math in `packages/shared`; do not duplicate them across `apps/web` and `apps/api`.