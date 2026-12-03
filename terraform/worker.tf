locals {
  worker_entry_file = "${path.module}/worker-build/index.js"
}

resource "cloudflare_worker" "runtime" {
  account_id = var.cloudflare_account_id
  name       = local.worker_service_name

  observability = {
    enabled = var.enable_worker_observability
  }

  subdomain = {
    enabled          = false
    previews_enabled = false
  }
}

resource "cloudflare_worker_version" "runtime" {
  account_id = var.cloudflare_account_id
  worker_id  = cloudflare_worker.runtime.id

  compatibility_date  = var.worker_compatibility_date
  compatibility_flags = var.worker_compatibility_flags
  main_module         = "index.js"

  modules = [{
    name         = "index.js"
    content_file = local.worker_entry_file
    content_type = "application/javascript+module"
  }]

  bindings = [
    {
      type    = "service"
      name    = "GRAPHQL"
      service = local.graphql_service_name
    },
    {
      type = "plain_text"
      name = "ENVIRONMENT"
      text = local.runtime_environment
    },
    {
      type = "plain_text"
      name = "AUTH_TOKEN_URL"
      text = var.auth_token_url
    },
    {
      type = "plain_text"
      name = "AUTH_SCOPE"
      text = var.auth_scope
    },
    {
      type = "secret_text"
      name = "AUTH_AUDIENCE"
      text = local.auth_audience_effective
    },
    {
      type = "secret_text"
      name = "AUTH_CLIENT_ID"
      text = local.directus_client_id_effective
    },
    {
      type = "secret_text"
      name = "AUTH_CLIENT_SECRET"
      text = local.directus_client_secret_effective
    },
    {
      type = "plain_text"
      name = "FUNCTION_TIMEOUT_MS"
      text = tostring(var.function_timeout_ms)
    },
    {
      type = "plain_text"
      name = "FUNCTION_MAX_RESPONSE_BYTES"
      text = tostring(var.function_max_response_bytes)
    },
  ]

  lifecycle {
    precondition {
      condition     = fileexists(local.worker_entry_file)
      error_message = "Missing bundled Worker entrypoint. Run the Wrangler dry-run bundle before Terraform apply."
    }
    precondition {
      condition     = trimspace(local.auth_audience_effective) != ""
      error_message = "The existing GraphQL audience could not be resolved."
    }
    precondition {
      condition     = trimspace(local.directus_client_id_effective) != "" && trimspace(local.directus_client_secret_effective) != ""
      error_message = "The existing external Directus service identity could not be resolved."
    }
  }
}

resource "cloudflare_workers_deployment" "runtime" {
  account_id  = var.cloudflare_account_id
  script_name = cloudflare_worker.runtime.name
  strategy    = "percentage"

  versions = [{
    version_id = cloudflare_worker_version.runtime.id
    percentage = 100
  }]
}
