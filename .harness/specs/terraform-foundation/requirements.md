---
status: completed
---
# Requirements: Terraform foundation

## Context

This milestone creates the near-$0/month AWS serverless base in `infra/` for region `ap-south-1` (Mumbai) as defined in [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
Local tooling verified during discovery: `Terraform v1.15.9` (`linux_amd64`).
`aws` CLI is not installed in this environment.
`infra/` currently contains `docker-compose.yml` (Floci) and `README.md`.

## Actors

- **Developer / Operator**: Runs `terraform fmt -check`, `terraform init`, `terraform validate`, `terraform plan`, and `terraform apply` against AWS `ap-south-1` (or optionally Floci at `http://localhost:4566`).
- **Browser client**: Fetches the static web app placeholder over HTTPS from CloudFront with strict security headers.
- **AWS Budgets**: Sends billing alerts to the configured operator email when monthly spend crosses thresholds.

## In Scope

1. `infra/main.tf`: Terraform version constraint (`>= 1.10`), partial `backend "s3" {}` config for encrypted remote state with native S3 locking (`use_lockfile = true`), and AWS provider (`ap-south-1`) with optional local endpoint support for Floci testing.
2. `infra/backend.hcl.example`: Template backend config (`bucket`, `key`, `region`, `encrypt`, `use_lockfile`) with no real account IDs or secrets.
3. `infra/variables.tf`: Input variables with validation (`aws_region`, `project_name`, `environment`, `alert_email`, `extra_connect_origins`, optional Floci endpoint variables).
4. `infra/outputs.tf`: Key outputs (DynamoDB table name/ARN, S3 bucket name/ARN, CloudFront distribution ID and domain name, budget name).
5. `infra/dynamodb.tf`: Single DynamoDB table `SangamTable` (`PAY_PER_REQUEST`, `PK` string hash key, `SK` string range key, TTL enabled on `expiresAt`, `deletion_protection_enabled = true`).
6. `infra/storage_cdn.tf`:
   - Private S3 bucket (`force_destroy = false`, Block Public Access enabled, SSE-S3 `AES256` encryption, bucket policy allowing only this CloudFront distribution via OAC).
   - Minimal static placeholder `index.html` uploaded via `aws_s3_object` (HTML inline or minimal object).
   - CloudFront Origin Access Control (OAC) with `sigv4` signing.
   - CloudFront response headers policy (`override = true`) enforcing CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`.
   - CloudFront distribution serving `/index.html` over HTTPS (`redirect-to-https`), with `custom_error_response` mapping `403` and `404` to `/index.html` (HTTP `200`) for SPA routing.
7. `infra/budget.tf`: `$5/month` AWS `COST` budget with notifications at `80%` `ACTUAL` and `100%` `FORECASTED` spend sent to `var.alert_email`.
8. Update root `.gitignore` to exclude Terraform state, `.terraform/`, `*.tfvars`, and `backend.hcl` (so real `alert_email` values and state bucket names are never committed).

## Out of Scope

- Idle-cost resources: NAT Gateways, VPCs, RDS, ElastiCache, or Load Balancers.
- DynamoDB Point-in-Time Recovery (PITR) or Global Secondary Indexes (GSIs).
- API Gateway HTTP/WebSocket APIs, Lambda functions, IAM execution roles, or CloudWatch log groups (later milestones).
- Auto-creating the Terraform state bucket inside the same root module (bootstrap chicken-and-egg; operator creates the encrypted, versioned, private state bucket once before `terraform init -backend-config=backend.hcl`).
- Separate DynamoDB state-locking table (uses native S3 `use_lockfile = true` in Terraform `>= 1.10`).
- Custom domain / ACM certificate / Route 53 records (uses default `*.cloudfront.net` domain).
- Automated `terraform apply` executed by the agent (operator runs `apply` manually with AWS credentials).

## Functional Requirements

- **FR-1 (Provider, region & remote state)**: Default AWS region is `ap-south-1`. Configure a partial `backend "s3" {}` block (using `encrypt = true` and native S3 lockfile `use_lockfile = true`, Terraform `>= 1.10`) so no bucket names or account IDs are hardcoded in `.tf` files. Provide `infra/backend.hcl.example` as a copy-paste template. Provider supports optional local endpoint settings (disabled by default) so Floci (`http://localhost:4566`) can be targeted without editing `.tf` files.
- **FR-2 (DynamoDB table)**: Provision `SangamTable` with `billing_mode = "PAY_PER_REQUEST"`, string `hash_key = "PK"`, string `range_key = "SK"`, TTL enabled on attribute `expiresAt`, and `deletion_protection_enabled = true`.
- **FR-3 (Private S3 bucket & placeholder)**: Provision a private S3 bucket with all four public access blocks enabled, SSE-S3 (`AES256`) default encryption, `force_destroy = false`, and an S3 bucket policy restricted via `AWS:SourceArn` to the CloudFront distribution. Upload a minimal static `index.html` placeholder via `aws_s3_object`.
- **FR-4 (CloudFront & OAC)**: Provision an S3 OAC (`sigv4`, `always`), a CloudFront distribution using `PriceClass_200` (includes Mumbai / India edge locations at low cost) with `viewer_protocol_policy = "redirect-to-https"`, `default_root_object = "index.html"`, and SPA error responses mapping `403` and `404` to `/index.html` with HTTP `200`.
- **FR-5 (Response headers policy)**: Enforce `override = true` for:
  - CSP: `default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' https:; connect-src 'self'` (plus validated `var.extra_connect_origins`); `style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`.
  - HSTS: `max_age_sec = 31536000`, `include_subdomains = true`, `preload = true`.
  - `X-Frame-Options: DENY`.
  - `X-Content-Type-Options: nosniff`.
  - `Referrer-Policy: strict-origin-when-cross-origin`.
- **FR-6 (AWS Budget)**: Provision a monthly `COST` budget with limit `"5"` `"USD"` and email notifications at `80%` `ACTUAL` and `100%` `FORECASTED` spend.

## Failure Modes and Edge Cases

- **FM-1 (Missing or invalid `alert_email`)**: `alert_email` has no default and is validated as a basic email string so Terraform fails during `plan` if omitted or malformed.
- **FM-2 (Invalid `extra_connect_origins`)**: Validate that every entry starts with `https://` or `wss://` (no semicolons or whitespace) so callers cannot inject extra CSP directives.
- **FM-3 (Local endpoint leak to AWS)**: When `use_local_endpoint = false` (default), skip all endpoint overrides, path-style S3 forcing, and credential-check skips.
- **FM-4 (Accidental state or PII commit)**: `.gitignore` excludes `.terraform/`, `*.tfstate`, `*.tfstate.*`, `*.tfvars`, and `backend.hcl`. `alert_email` is marked `sensitive = true`.
- **FM-6 (State bucket bootstrap & concurrent applies)**: Remote state relies on a pre-existing encrypted, versioned, private S3 bucket and `use_lockfile = true` so concurrent runs cannot corrupt state.
- **FM-5 (Accidental data/bucket destruction)**: S3 sets `force_destroy = false` and DynamoDB sets `deletion_protection_enabled = true`.

## Security and PII Boundaries

- Zero real email addresses, state bucket names, account IDs, access keys, `backend.hcl`, or `.tfvars` files committed to git.
- `alert_email` is declared `sensitive = true` with no default and is never exported in `outputs.tf`.
- S3 bucket is strictly private; access is granted only to `cloudfront.amazonaws.com` scoped by `AWS:SourceArn`.
- CSP uses `override = true` and forbids framing (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), plugins (`object-src 'none'`), and untrusted script/frame origins.
- Zero idle-cost AWS resources exist in `infra/`.

## Acceptance Criteria

1. `terraform -chdir=infra fmt -check` exits `0`.
2. `terraform -chdir=infra init -backend=false` exits `0`.
3. `terraform -chdir=infra validate` exits `0`.
4. `git status` shows no `*.tfstate`, `.terraform/`, `*.tfvars`, `backend.hcl`, secrets, or real emails.
5. (Manual operator verification) Bootstrap a private, versioned, encrypted S3 state bucket in `ap-south-1`, run `terraform -chdir=infra init -backend-config=backend.hcl` and `terraform -chdir=infra apply -var="alert_email=<you>"`, and confirm `SangamTable`, CloudFront headers, `$5/month` budget alert, and remote state object in S3.

## Risks and Notes for Spec Phase

- **Floci compatibility**: Floci may not fully emulate `aws_budgets_budget`, CloudFront OAC, or response headers policies. Keep real AWS `ap-south-1` as the primary target and verify which resources Floci supports before relying on full local `terraform apply`.
- **CloudFront `default_ttl` / SPA error caching**: Set sensible defaults (for example, `error_caching_min_ttl = 0` or `60` on `403`/`404`) so missing objects do not stay stale.
- **Provider lock file**: `infra/.terraform.lock.hcl` is generated by `terraform init` and should be noted in `spec.md` (`## Target Files` or exempt note).
- **Minimal diff**: Keep implementation milestones small (`plan.md`), at most 2 files per milestone.
