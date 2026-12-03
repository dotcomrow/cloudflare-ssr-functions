output "worker_service_name" {
  description = "Private Worker service name used by shell service bindings."
  value       = cloudflare_worker.runtime.name
}

output "deployment_environment" {
  value = local.deployment_environment
}
