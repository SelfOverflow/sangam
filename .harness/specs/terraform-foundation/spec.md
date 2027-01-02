---
status: completed
---
# Technical Spec: AWS Terraform foundation

## Target Files

- .gitignore
- infra/main.tf
- infra/backend.hcl.example
- infra/variables.tf
- infra/outputs.tf
- infra/dynamodb.tf
- infra/storage_cdn.tf
- infra/budget.tf
- infra/.terraform.lock.hcl

## Architecture Overview

This milestone defines the near-$0/month serverless AWS foundation in `infra/` targeting `ap-south-1` (Mumbai).
All resources scale to zero when idle; no NAT Gateways, VPCs, RDS, ElastiCache, or Load Balancers exist.
State is stored remotely in a pre-existing encrypted, versioned, private S3 bucket configured via partial `backend "s3" {}` and `infra/backend.hcl.example` (uses native S3 locking `use_lockfile = true` in Terraform `>= 1.10`, avoiding a separate DynamoDB lock table).
Local state files, `.terraform/`, `*.tfvars`, and `backend.hcl` are gitignored.
The AWS provider supports optional local endpoint overrides for Floci (`http://localhost:4566`) disabled by default.

## File Contracts

### `.gitignore`

Append Terraform exclusions (keep existing entries unchanged):
- `.terraform/`
- `*.tfstate`
- `*.tfstate.*`
- `*.tfvars`
- `backend.hcl`

### `infra/main.tf`

- `terraform`:
  - `required_version = ">= 1.10"` (needed for native S3 `use_lockfile` locking)
  - `required_providers.aws`: `source = "hashicorp/aws"`, `version = ">= 5.80, < 7.0"`
  - `backend "s3" {}` (partial config supplied at `terraform init -backend-config=backend.hcl`)
- `provider "aws"`:
  - `region = var.aws_region`
  - `s3_use_path_style = var.use_local_endpoint`
  - `skip_credentials_validation = var.use_local_endpoint`
  - `skip_metadata_api_check = var.use_local_endpoint`
  - `skip_requesting_account_id = var.use_local_endpoint`
  - Static `endpoints` block mapping `budgets`, `cloudfront`, `dynamodb`, `s3`, and `sts` to `var.use_local_endpoint ? var.local_endpoint_url : null` (Terraform does not allow `dynamic` inside `provider` blocks).
  - `default_tags.tags = { Project = var.project_name, Environment = var.environment, ManagedBy = "terraform" }`
- `data "aws_caller_identity" "current" {}`

### `infra/backend.hcl.example`

Template partial backend config (never commit real `backend.hcl`):
```hcl
bucket       = "replace-with-your-terraform-state-bucket"
key          = "sangam/prod/terraform.tfstate"
region       = "ap-south-1"
encrypt      = true
use_lockfile = true
```

For Floci local testing, copy to `backend.hcl` and add `use_path_style = true`, `skip_credentials_validation = true`, `skip_metadata_api_check = true`, `skip_requesting_account_id = true`, and `endpoints = { s3 = "http://localhost:4566" }`.

### `infra/variables.tf`

| Variable | Type | Default | Sensitive | Validation |
| --- | --- | --- | --- | --- |
| `aws_region` | `string` | `"ap-south-1"` | `false` | Non-empty string |
| `project_name` | `string` | `"sangam"` | `false` | Matches `^[a-z0-9-]+$` (safe for S3 bucket names) |
| `environment` | `string` | `"prod"` | `false` | One of `"dev"`, `"staging"`, `"prod"` |
| `alert_email` | `string` | *(required)* | `true` | Matches `^[^@\s]+@[^@\s]+\.[^@\s]+$` |
| `extra_connect_origins` | `list(string)` | `[]` | `false` | Every element matches `^(https|wss)://[^\s;]+$` (prevents CSP directive injection) |
| `use_local_endpoint` | `bool` | `false` | `false` | — |
| `local_endpoint_url` | `string` | `"http://localhost:4566"` | `false` | Starts with `http://` or `https://` |

### `infra/dynamodb.tf`

Resource `aws_dynamodb_table.main`:
- `name = "SangamTable"`
- `billing_mode = "PAY_PER_REQUEST"`
- `hash_key = "PK"`, `range_key = "SK"`
- `attribute`: `PK` (`S`), `SK` (`S`)
- `ttl`: `attribute_name = "expiresAt"`, `enabled = true`
- `deletion_protection_enabled = true`

No GSIs and no PITR.

### `infra/storage_cdn.tf`

1. `aws_s3_bucket.web`:
   - `bucket = "${var.project_name}-${var.environment}-web-${data.aws_caller_identity.current.account_id}"`
   - `force_destroy = false`
2. `aws_s3_bucket_public_access_block.web`: all four flags `true`.
3. `aws_s3_bucket_server_side_encryption_configuration.web`: `sse_algorithm = "AES256"`.
4. `aws_s3_object.placeholder`:
   - `bucket = aws_s3_bucket.web.id`
   - `key = "index.html"`
   - `content_type = "text/html; charset=utf-8"`
   - Minimal inline HTML5 document (`<!doctype html>...<title>Sangam</title>...`)
   - `etag = md5(local.placeholder_html)`
5. `aws_cloudfront_origin_access_control.web`:
   - `name = "${var.project_name}-${var.environment}-web-oac"`
   - `origin_access_control_origin_type = "s3"`
   - `signing_behavior = "always"`
   - `signing_protocol = "sigv4"`
6. `aws_cloudfront_response_headers_policy.security`:
   - `locals.csp_header`: joins `connect-src 'self'` with `var.extra_connect_origins` (when non-empty) inside:
     `default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' https:; connect-src 'self'<extra>; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`
   - All security headers use `override = true`:
     - `content_security_policy`: `local.csp_header`
     - `content_type_options`: enabled (`nosniff`)
     - `frame_options`: `"DENY"`
     - `referrer_policy`: `"strict-origin-when-cross-origin"`
     - `strict_transport_security`: `access_control_max_age_sec = 31536000`, `include_subdomains = true`, `preload = true`
7. `aws_cloudfront_distribution.web`:
   - `enabled = true`, `is_ipv6_enabled = true`, `default_root_object = "index.html"`, `price_class = "PriceClass_200"`
   - `origin`: `domain_name = aws_s3_bucket.web.bucket_regional_domain_name`, `origin_id = "s3-web"`, `origin_access_control_id = aws_cloudfront_origin_access_control.web.id`
   - `default_cache_behavior`: `target_origin_id = "s3-web"`, `viewer_protocol_policy = "redirect-to-https"`, `allowed_methods = ["GET", "HEAD"]`, `cached_methods = ["GET", "HEAD"]`, `compress = true`, managed `CachingOptimized` policy (`658327ea-f89d-4fab-a63d-7e88639e58f6`), `response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id`
   - `custom_error_response`: `403` and `404` -> `response_page_path = "/index.html"`, `response_code = 200`, `error_caching_min_ttl = 60`
   - `restrictions.geo_restriction.restriction_type = "none"`
   - `viewer_certificate.cloudfront_default_certificate = true`
8. `data.aws_iam_policy_document.web_bucket` + `aws_s3_bucket_policy.web`:
   - Allows `s3:GetObject` for principal `cloudfront.amazonaws.com` on `${aws_s3_bucket.web.arn}/*`
   - Condition `StringEquals` on `AWS:SourceArn = aws_cloudfront_distribution.web.arn`

### `infra/budget.tf`

Resource `aws_budgets_budget.monthly`:
- `name = "${var.project_name}-${var.environment}-monthly-budget"`
- `budget_type = "COST"`
- `limit_amount = "5"`, `limit_unit = "USD"`
- `time_unit = "MONTHLY"`
- Two `notification` blocks:
  - `GREATER_THAN` `80` `PERCENTAGE` `ACTUAL` -> `[var.alert_email]`
  - `GREATER_THAN` `100` `PERCENTAGE` `FORECASTED` -> `[var.alert_email]`

### `infra/outputs.tf`

Outputs (never export `alert_email`):
- `dynamodb_table_name`
- `dynamodb_table_arn`
- `web_bucket_name`
- `web_bucket_arn`
- `cloudfront_distribution_id`
- `cloudfront_domain_name`
- `budget_name`

## Zero-PII and Security Rules

- `alert_email` is required, `sensitive = true`, validated, never defaulted, and never exported in `outputs.tf`.
- `.gitignore` blocks `.terraform/`, `*.tfstate`, `*.tfstate.*`, `*.tfvars`, and `backend.hcl`.
- S3 bucket blocks all public access, encrypts at rest (`AES256`), disables `force_destroy`, and accepts reads only from this CloudFront distribution via OAC (`AWS:SourceArn`).
- CloudFront enforces HTTPS redirect and `override = true` on CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, and `Referrer-Policy`.
- `extra_connect_origins` rejects semicolons and whitespace to block CSP header injection.
- DynamoDB enables `deletion_protection_enabled = true`.
- Zero idle-cost AWS resources exist in `infra/`.

## Verification Matrix

| Requirement / Risk | Check | Expected Result |
| --- | --- | --- |
| Formatting (AC-1) | `terraform -chdir=infra fmt -check` | Exits `0` |
| Provider init (AC-2) | `terraform -chdir=infra init -backend=false` | Exits `0` and writes `infra/.terraform.lock.hcl` |
| Static validation (AC-3) | `terraform -chdir=infra validate` | Exits `0` (`Success! The configuration is valid.`) |
| No secrets/state (AC-4) | `git status` | No `.terraform/`, `*.tfstate*`, `*.tfvars`, `backend.hcl`, or real emails |
| Existing repo checks | `npm test && npm run format:check` | Exits `0` (unaffected) |
| Live AWS provisioning (AC-5, manual) | `terraform -chdir=infra init -backend-config=backend.hcl && terraform -chdir=infra apply -var="alert_email=<you>"` | Stores encrypted state in S3 with `use_lockfile` locking, creates `SangamTable`, serves placeholder over CloudFront with CSP/HSTS headers, activates `$5/month` budget |

## Notes

- **State bucket bootstrap**: Terraform cannot create the S3 bucket used by its own `backend "s3"`. Create a private, versioned, SSE-S3 encrypted bucket in `ap-south-1` once before running `terraform init -backend-config=backend.hcl`.
- **Provider download**: `terraform init -backend=false` requires network access to `registry.terraform.io` (outside the standard sandbox).
- **Floci compatibility**: `aws_budgets_budget`, CloudFront OAC, and response headers policies may have partial emulation in Floci; treat real AWS `ap-south-1` as the authoritative apply target.
- **No `dynamic` in `provider`**: Static `endpoints` block with conditional `null` values is used so Terraform parses cleanly.
- **Minimal diff**: Plan milestones in `plan.md` at most 2 files per milestone.
