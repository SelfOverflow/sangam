---
status: completed
---
# Implementation Plan: AWS Terraform foundation

## Rules for Every Milestone

- Modify at most 2 files per milestone (excluding generated `infra/.terraform.lock.hcl` in Milestone 2) so every commit stays inside `[minimal-diff]` (`max_files = 6`, `max_lines = 250`).
- Commit each milestone separately before starting the next.
- Start with Red: run a failing check before writing code.
- Active checks:
  - Always: `git status -s` shows no `.terraform/`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, secrets, or real emails.
  - From Milestone 2 onward: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate`.
- Never run `terraform apply` automatically; the operator runs `apply` manually with AWS credentials.

## Milestones

### Milestone 1: Terraform ignore rules and backend config template

**Files (2):** `.gitignore`, `infra/backend.hcl.example`

- **Red**: Confirm `grep -q '\.tfstate' .gitignore && grep -q 'backend\.hcl' .gitignore && test -f infra/backend.hcl.example` exits non-zero.
- **Green**:
  - Append `.terraform/`, `*.tfstate`, `*.tfstate.*`, `*.tfvars`, and `backend.hcl` to `.gitignore` without removing existing entries.
  - Create `infra/backend.hcl.example` with placeholder `bucket`, `key`, `region = "ap-south-1"`, `encrypt = true`, and `use_lockfile = true`.
- **Refactor**: None.
- **Checks**: `grep -q '\.tfstate' .gitignore && grep -q '\.tfvars' .gitignore && grep -q 'backend\.hcl' .gitignore && grep -q '\.terraform/' .gitignore && test -f infra/backend.hcl.example` and `git status -s` pass.

### Milestone 2: Provider, partial S3 backend, variables, and lock file

**Files (2 + generated lock):** `infra/main.tf`, `infra/variables.tf`, `infra/.terraform.lock.hcl`

- **Red**: Confirm `terraform -chdir=infra validate` exits non-zero (no Terraform files yet).
- **Green**:
  - Create `infra/main.tf` with `required_version = ">= 1.10"`, `backend "s3" {}`, `hashicorp/aws` (`>= 5.80, < 7.0`), static `endpoints` block using conditional `null` values for optional Floci testing, `default_tags`, and `data "aws_caller_identity" "current" {}`.
  - Create `infra/variables.tf` with all 7 variables and validation blocks per `spec.md` (`alert_email` required + `sensitive = true`, `extra_connect_origins` blocking semicolons/whitespace).
  - Run `terraform -chdir=infra init -backend=false` to generate `infra/.terraform.lock.hcl`.
- **Refactor**: None.
- **Checks**: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` and `git status -s` pass.

### Milestone 3: DynamoDB single table (`SangamTable`)

**Files (1):** `infra/dynamodb.tf`

- **Red**: Confirm `test -f infra/dynamodb.tf` exits non-zero.
- **Green**: Create `infra/dynamodb.tf` defining `aws_dynamodb_table.main` (`name = "SangamTable"`, `PAY_PER_REQUEST`, string `PK`/`SK` keys, TTL on `expiresAt`, `deletion_protection_enabled = true`, no GSIs or PITR).
- **Refactor**: None.
- **Checks**: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` and `git status -s` pass.

### Milestone 4: Private S3 bucket, CloudFront OAC, and security headers

**Files (1):** `infra/storage_cdn.tf`

- **Red**: Confirm `test -f infra/storage_cdn.tf` exits non-zero.
- **Green**: Create `infra/storage_cdn.tf` per `spec.md`:
  - Private S3 bucket (`force_destroy = false`), all 4 public access blocks, SSE-S3 `AES256`.
  - Minimal inline placeholder `index.html` via `aws_s3_object`.
  - S3 OAC (`sigv4`, `always`).
  - CloudFront response headers policy (`override = true` for strict CSP with `extra_connect_origins`, HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`).
  - CloudFront distribution (`PriceClass_200`, `redirect-to-https`, managed `CachingOptimized` policy, `403`/`404` -> `/index.html` HTTP `200`, `error_caching_min_ttl = 60`).
  - Bucket policy allowing `s3:GetObject` only from `cloudfront.amazonaws.com` scoped by `AWS:SourceArn`.
- **Refactor**: None.
- **Checks**: `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` and `git status -s` pass.

### Milestone 5: Monthly AWS Budget and outputs

**Files (2):** `infra/budget.tf`, `infra/outputs.tf`

- **Red**: Confirm `test -f infra/budget.tf && test -f infra/outputs.tf` exits non-zero.
- **Green**:
  - Create `infra/budget.tf` defining `aws_budgets_budget.monthly` (`$5` `USD` `MONTHLY` `COST`, notifications at `80%` `ACTUAL` and `100%` `FORECASTED` to `var.alert_email`).
  - Create `infra/outputs.tf` exporting `dynamodb_table_name`, `dynamodb_table_arn`, `web_bucket_name`, `web_bucket_arn`, `cloudfront_distribution_id`, `cloudfront_domain_name`, and `budget_name` (never `alert_email`).
- **Refactor**: Confirm zero idle-cost resources (`aws_nat_gateway`, `aws_db_instance`, `aws_elasticache`, `aws_lb`) appear in `infra/*.tf`.
- **Checks**:
  - `terraform -chdir=infra fmt -check && terraform -chdir=infra validate` exit `0`.
  - `npm test && npm run format:check` exit `0`.
  - `git status -s` shows no `.terraform/`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, secrets, or real emails.

## Notes and Risks

- **Network for `terraform init`**: Milestone 2 runs `terraform -chdir=infra init -backend=false`, which requires network access to `registry.terraform.io` to fetch `hashicorp/aws`.
- **Manual state bucket bootstrap & apply**: Before the first real apply, create a private, versioned, SSE-S3 encrypted state bucket in `ap-south-1`, copy `infra/backend.hcl.example` to `infra/backend.hcl` with the bucket name, then run `terraform -chdir=infra init -backend-config=backend.hcl && terraform -chdir=infra apply -var="alert_email=<you>"`.
- **Pre-condition for implementation**: `requirements.md`, `spec.md`, and `plan.md` are still `status: draft`. Approve them before running `/tdd-feature terraform-foundation`.
