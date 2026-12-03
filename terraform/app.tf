locals {
  deployment_environment = lower(trimspace(var.deployment_environment))
  is_preview             = local.deployment_environment == "preview"
  worker_service_name    = local.is_preview ? var.worker_service_name_preview : var.worker_service_name_production
  graphql_service_name   = local.is_preview ? var.graphql_service_name_preview : var.graphql_service_name_production
  runtime_environment    = local.is_preview ? "preview" : "production"
}
