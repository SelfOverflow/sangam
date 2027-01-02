variable "aws_region" {
  description = "AWS region for deployment."
  type        = string
  default     = "ap-south-1"

  validation {
    condition     = length(trimspace(var.aws_region)) > 0
    error_message = "aws_region must not be empty."
  }
}

variable "project_name" {
  description = "Lowercase project identifier used in resource names."
  type        = string
  default     = "sangam"

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.project_name))
    error_message = "project_name may contain only lowercase letters, digits, and hyphens."
  }
}

variable "environment" {
  description = "Deployment environment name."
  type        = string
  default     = "prod"

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of: dev, staging, prod."
  }
}

variable "alert_email" {
  description = "Email address for AWS Budget alerts. Never commit real values."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alert_email))
    error_message = "alert_email must be a valid email address."
  }
}

variable "extra_connect_origins" {
  description = "Additional https:// or wss:// origins allowed by CSP connect-src."
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for origin in var.extra_connect_origins : can(regex("^(https|wss)://[^\\s;]+$", origin))
    ])
    error_message = "Each origin must start with https:// or wss:// and contain no whitespace or semicolons."
  }
}

variable "use_local_endpoint" {
  description = "Route AWS provider requests to local_endpoint_url (for Floci testing)."
  type        = bool
  default     = false
}

variable "local_endpoint_url" {
  description = "Local AWS emulator endpoint used when use_local_endpoint is true."
  type        = string
  default     = "http://localhost:4566"

  validation {
    condition     = can(regex("^https?://[^\\s]+$", var.local_endpoint_url))
    error_message = "local_endpoint_url must start with http:// or https://."
  }
}

variable "auth0_issuer_url" {
  description = "Auth0 tenant issuer URL (https://...)."
  type        = string

  validation {
    condition     = can(regex("^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?(/([A-Za-z0-9_~-][A-Za-z0-9._~-]*|\\.[A-Za-z0-9_~-][A-Za-z0-9._~-]*|\\.\\.[A-Za-z0-9._~-]+))*/?$", var.auth0_issuer_url))
    error_message = "auth0_issuer_url must be a valid https:// URL without userinfo, query, fragment, or dot segments."
  }
}

variable "auth0_audience" {
  description = "Auth0 API audience identifier."
  type        = string

  validation {
    condition     = length(trimspace(var.auth0_audience)) > 0
    error_message = "auth0_audience must not be empty."
  }
}

variable "extra_cors_origins" {
  description = "Additional https:// origins (or http://localhost for dev) allowed by HTTP API CORS."
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for origin in var.extra_cors_origins : can(regex("^(https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*|http://(localhost|127\\.0\\.0\\.1))(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$", origin))
    ])
    error_message = "Each CORS origin must be an exact https:// origin (or http://localhost) without userinfo, path, query, or wildcard."
  }
}
