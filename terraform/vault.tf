data "vault_kv_secret_v2" "auth_audience" {
  count = var.auth_audience_lookup_from_vault ? 1 : 0
  mount = var.auth_audience_vault_mount
  name  = var.auth_audience_vault_name
}

data "vault_kv_secret_v2" "directus_client_id" {
  count = var.directus_client_lookup_from_vault ? 1 : 0
  mount = var.directus_client_vault_mount
  name  = var.directus_client_id_vault_name
}

data "vault_kv_secret_v2" "directus_client_secret" {
  count = var.directus_client_lookup_from_vault ? 1 : 0
  mount = var.directus_client_vault_mount
  name  = var.directus_client_secret_vault_name
}

locals {
  auth_audience_effective = var.auth_audience_lookup_from_vault ? trimspace(try(
    data.vault_kv_secret_v2.auth_audience[0].data[var.auth_audience_vault_field],
    "",
  )) : trimspace(var.auth_audience)

  directus_client_id_effective = var.directus_client_lookup_from_vault ? trimspace(try(
    data.vault_kv_secret_v2.directus_client_id[0].data[var.directus_client_vault_field],
    "",
  )) : trimspace(var.directus_client_id)

  directus_client_secret_effective = var.directus_client_lookup_from_vault ? trimspace(try(
    data.vault_kv_secret_v2.directus_client_secret[0].data[var.directus_client_vault_field],
    "",
  )) : trimspace(var.directus_client_secret)
}
