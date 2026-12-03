variable "cloudflare_token" {
  description = "Cloudflare API token supplied by the existing HCP Terraform variable set."
  type        = string
  sensitive   = true
}

variable "cloudflare_account_id" {
  description = "Cloudflare account identifier."
  type        = string
}

variable "deployment_environment" {
  description = "Worker target: preview or production."
  type        = string
  default     = "production"

  validation {
    condition     = contains(["preview", "production"], lower(trimspace(var.deployment_environment)))
    error_message = "deployment_environment must be preview or production."
  }
}

variable "worker_service_name_production" {
  description = "Private production Worker service name."
  type        = string
  default     = "suncoast-ssr-functions"
}

variable "worker_service_name_preview" {
  description = "Private preview Worker service name."
  type        = string
  default     = "suncoast-ssr-functions-preview"
}

variable "graphql_service_name_production" {
  description = "Production GraphQL proxy service binding target."
  type        = string
  default     = "cf-suncoast-graphql-proxy-prod"
}

variable "graphql_service_name_preview" {
  description = "Preview GraphQL proxy service binding target."
  type        = string
  default     = "cf-suncoast-graphql-proxy-dev"
}

variable "worker_compatibility_date" {
  description = "Cloudflare Workers compatibility date."
  type        = string
  default     = "2026-02-17"
}

variable "worker_compatibility_flags" {
  description = "Cloudflare Workers compatibility flags."
  type        = list(string)
  default     = ["nodejs_compat", "fetch_redirect_error"]
}

variable "enable_worker_observability" {
  description = "Enable Cloudflare Worker observability."
  type        = bool
  default     = true
}

variable "function_timeout_ms" {
  description = "Maximum GraphQL function request time."
  type        = number
  default     = 5000

  validation {
    condition     = var.function_timeout_ms >= 100 && var.function_timeout_ms <= 30000
    error_message = "function_timeout_ms must be between 100 and 30000."
  }
}

variable "function_max_response_bytes" {
  description = "Maximum GraphQL response bytes accepted by the runtime."
  type        = number
  default     = 1048576

  validation {
    condition     = var.function_max_response_bytes >= 1024 && var.function_max_response_bytes <= 10485760
    error_message = "function_max_response_bytes must be between 1024 and 10485760."
  }
}

variable "auth_token_url" {
  description = "External realm client-credentials token endpoint."
  type        = string
  default     = "https://auth-origin.suncoast.systems/realms/external/protocol/openid-connect/token"

  validation {
    condition     = can(regex("^https://[^\\s]+/realms/external/", trimspace(var.auth_token_url)))
    error_message = "auth_token_url must be an HTTPS endpoint in the external realm."
  }
}

variable "auth_scope" {
  description = "Optional client-credentials scope."
  type        = string
  default     = ""
}

variable "auth_audience" {
  description = "Direct audience override used when Vault audience lookup is disabled."
  type        = string
  default     = ""
}

variable "auth_audience_lookup_from_vault" {
  description = "Resolve the existing GraphQL API client id from Vault as the token audience."
  type        = bool
  default     = true
}

variable "auth_audience_vault_mount" {
  description = "Vault KVv2 mount for the GraphQL audience."
  type        = string
  default     = "secret"
}

variable "auth_audience_vault_name" {
  description = "Vault secret containing the GraphQL API client id."
  type        = string
  default     = "keycloak-client-id-graphql-api"
}

variable "auth_audience_vault_field" {
  description = "Vault field containing the GraphQL audience."
  type        = string
  default     = "value"
}

variable "directus_client_lookup_from_vault" {
  description = "Resolve the existing external site Directus client from Vault."
  type        = bool
  default     = true
}

variable "directus_client_id" {
  description = "Direct client id override used only when Vault lookup is disabled."
  type        = string
  default     = ""
  sensitive   = true
}

variable "directus_client_secret" {
  description = "Direct client secret override used only when Vault lookup is disabled."
  type        = string
  default     = ""
  sensitive   = true
}

variable "directus_client_vault_mount" {
  description = "Vault KVv2 mount for existing Directus service identity."
  type        = string
  default     = "secret"
}

variable "directus_client_id_vault_name" {
  description = "Vault secret containing the external site Directus client id."
  type        = string
  default     = "keycloak-client-id-cms-site-external"
}

variable "directus_client_secret_vault_name" {
  description = "Vault secret containing the external site Directus client secret."
  type        = string
  default     = "keycloak-client-secret-cms-site-external"
}

variable "directus_client_vault_field" {
  description = "Vault field used by both Directus credential secrets."
  type        = string
  default     = "value"
}

variable "vault_addr" {
  description = "Vault address supplied by the existing HCP Terraform variable set."
  type        = string
  default     = ""
}

variable "vault_token" {
  description = "Vault token supplied by the existing HCP Terraform variable set."
  type        = string
  default     = ""
  sensitive   = true
}

variable "vault_namespace" {
  description = "Optional Vault namespace."
  type        = string
  default     = ""
}
