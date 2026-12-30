# health's failover Worker. Its secrets (ADMIN_TOKEN, RESEND_API_KEY and
# ALERT_EMAIL_TO) are set in the dashboard, never here.
resource "cloudflare_workers_script" "health_failover" {
  account_id     = local.account_id
  script_name    = "health-failover"
  content_file   = local.failover_script
  content_sha256 = filesha256(local.failover_script)
  main_module    = "index.js"
  # The same date as in the Worker's vitest.config.js, so the tests run what is live.
  compatibility_date = "2026-12-15"

  bindings = [
    { name = "FAILOVER", type = "durable_object_namespace", class_name = "Failover" },
    { name = "CONTROL_HOST", type = "plain_text", text = local.failover_hosts.control },
    { name = "PUBLIC_HOST", type = "plain_text", text = local.failover_hosts.public },
    { name = "GOOGLE_ORIGIN", type = "plain_text", text = var.health_failover.google_origin },
    { name = "AZURE_ORIGIN", type = "plain_text", text = "https://${var.health_failover.azure_app}.${var.container_apps_default_domain}" },
    { name = "EMAIL_FROM", type = "plain_text", text = var.health_failover.email_from },
  ]
  # Without this, an upload deletes the dashboard's secrets.
  keep_bindings = ["secret_text"]

  # Leave as it is once applied: from 5.30 the provider sends it only while the
  # Worker's own tag differs. A new class needs a new new_tag.
  migrations = {
    new_tag            = "v1"
    new_sqlite_classes = ["Failover"]
  }

  observability = {
    enabled             = true
    redact_query_string = true
    # Invocation logs record each request's URL, and health's carry sign-in codes.
    logs = { enabled = true, invocation_logs = false }
  }

  # Its Durable Object is the only record of which side is active.
  lifecycle {
    prevent_destroy = true
  }
}

# Makes its own DNS record, so it doesn't belong in `records`.
resource "cloudflare_workers_custom_domain" "health_failover" {
  for_each = toset([local.failover_hosts.control])

  account_id = local.account_id
  zone_id    = data.cloudflare_zone.this.zone_id
  hostname   = each.value
  service    = cloudflare_workers_script.health_failover.script_name
}

# A route, not a custom domain: only a route can fail open, which sends people
# straight to the record's own target, Google, once the free daily requests run
# out. That switch is in the dashboard only.
resource "cloudflare_workers_route" "health" {
  zone_id = data.cloudflare_zone.this.zone_id
  pattern = "${local.failover_hosts.public}/*"
  script  = cloudflare_workers_script.health_failover.script_name

  lifecycle {
    precondition {
      condition     = try(local.records["CNAME ${var.health_failover.public_subdomain}"].proxied, true)
      error_message = "The public host's record must be proxied: a route does nothing on a DNS-only name."
    }
  }
}

# No script, so these skip the Worker: Google renews its certificate for the
# host through them.
resource "cloudflare_workers_route" "health_certificate" {
  zone_id = data.cloudflare_zone.this.zone_id
  pattern = "${local.failover_hosts.public}/.well-known/acme-challenge/*"
}

resource "cloudflare_workers_cron_trigger" "health_failover" {
  account_id  = local.account_id
  script_name = cloudflare_workers_script.health_failover.script_name
  schedules   = [{ cron = "* * * * *" }]
}

resource "cloudflare_workers_script_subdomain" "health_failover" {
  account_id       = local.account_id
  script_name      = cloudflare_workers_script.health_failover.script_name
  enabled          = false
  previews_enabled = false
}
