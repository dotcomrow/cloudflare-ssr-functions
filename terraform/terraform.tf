terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = ">= 5.11.0, < 6.0.0"
    }
    vault = {
      source  = "hashicorp/vault"
      version = "~> 4.0"
    }
  }
}

provider "cloudflare" {
  api_token = var.cloudflare_token
}

provider "vault" {
  address   = trimspace(var.vault_addr) != "" ? var.vault_addr : null
  token     = trimspace(var.vault_token) != "" ? var.vault_token : null
  namespace = trimspace(var.vault_namespace) != "" ? var.vault_namespace : null
}
