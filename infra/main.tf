terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.80, < 7.0"
    }
  }

  # Partial config supplied via: terraform init -backend-config=backend.hcl
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region

  s3_use_path_style           = var.use_local_endpoint
  skip_credentials_validation = var.use_local_endpoint
  skip_metadata_api_check     = var.use_local_endpoint
  skip_requesting_account_id  = var.use_local_endpoint

  endpoints {
    apigatewayv2 = var.use_local_endpoint ? var.local_endpoint_url : null
    budgets      = var.use_local_endpoint ? var.local_endpoint_url : null
    cloudfront   = var.use_local_endpoint ? var.local_endpoint_url : null
    dynamodb     = var.use_local_endpoint ? var.local_endpoint_url : null
    iam          = var.use_local_endpoint ? var.local_endpoint_url : null
    lambda       = var.use_local_endpoint ? var.local_endpoint_url : null
    logs         = var.use_local_endpoint ? var.local_endpoint_url : null
    s3           = var.use_local_endpoint ? var.local_endpoint_url : null
    sts          = var.use_local_endpoint ? var.local_endpoint_url : null
  }

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
