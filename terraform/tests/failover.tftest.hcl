mock_provider "cloudflare" {
  mock_data "cloudflare_zone" {
    defaults = {
      zone_id = "0123456789abcdef0123456789abcdef"
      account = { id = "acc0123456789abcdef0123456789ab", name = "test" }
    }
  }
}

variables {
  zone_name                     = "example.com"
  container_apps_default_domain = "env-1234.northeurope.azurecontainerapps.io"
  custom_domain_verification_id = "ABC123"
  backup_bucket_name            = "test-backups"
  health_failover = {
    control_subdomain = "failover"
    public_subdomain  = "next"
    google_origin     = "https://google.example.net"
    azure_app         = "ca-health"
    email_from        = "failover <failover@example.com>"
  }
  records = {
    "CNAME next" = { type = "CNAME", name = "next", content = "ghs.example.net", proxied = true }
  }
}

run "worker_answers_on_its_two_hosts_only" {
  command = plan

  assert {
    condition     = toset([for d in cloudflare_workers_custom_domain.health_failover : d.hostname]) == toset(["failover.example.com"])
    error_message = "Only the control host is a custom domain, which can't fail open."
  }
  assert {
    condition     = cloudflare_workers_route.health.pattern == "next.example.com/*" && cloudflare_workers_route.health.script == "health-failover"
    error_message = "Every path on the public host should reach the Worker."
  }
  assert {
    condition     = !cloudflare_workers_script_subdomain.health_failover.enabled && !cloudflare_workers_script_subdomain.health_failover.previews_enabled
    error_message = "workers.dev and preview URLs should be off."
  }
  assert {
    condition     = keys(cloudflare_dns_record.this) == ["CNAME next"] && cloudflare_dns_record.this["CNAME next"].proxied
    error_message = "The public host's record is proxied, and the control host makes its own."
  }
  assert {
    condition     = output.health_failover == { control = "https://failover.example.com", public = "https://next.example.com" }
    error_message = "The addresses should be output."
  }
}

run "certificate_renewal_skips_the_worker" {
  command = plan

  assert {
    condition     = cloudflare_workers_route.health_certificate.pattern == "next.example.com/.well-known/acme-challenge/*" && cloudflare_workers_route.health_certificate.script == null
    error_message = "Google answers these itself, to renew the host's certificate."
  }
}

run "public_host_must_be_proxied" {
  command = plan

  variables {
    records = {
      "CNAME next" = { type = "CNAME", name = "next", content = "ghs.example.net" }
    }
  }

  expect_failures = [cloudflare_workers_route.health]
}

run "worker_is_told_its_hosts_and_origins" {
  command = plan

  assert {
    condition = {
      for b in cloudflare_workers_script.health_failover.bindings : b.name => nonsensitive(b.text) if b.type == "plain_text"
      } == {
      CONTROL_HOST  = "failover.example.com"
      PUBLIC_HOST   = "next.example.com"
      GOOGLE_ORIGIN = "https://google.example.net"
      AZURE_ORIGIN  = "https://ca-health.env-1234.northeurope.azurecontainerapps.io"
      EMAIL_FROM    = "failover <failover@example.com>"
    }
    error_message = "The Worker reads these names from its environment."
  }
}

run "secrets_are_kept_but_never_set" {
  command = plan

  assert {
    condition     = cloudflare_workers_script.health_failover.keep_bindings == toset(["secret_text"])
    error_message = "Without this an upload deletes the secrets set in the dashboard."
  }
  assert {
    condition     = !contains([for b in cloudflare_workers_script.health_failover.bindings : b.type], "secret_text")
    error_message = "Secrets must not go through Terraform's state."
  }
}

run "state_is_a_sqlite_durable_object" {
  command = plan

  assert {
    condition     = one([for b in cloudflare_workers_script.health_failover.bindings : b.class_name if b.type == "durable_object_namespace" && b.name == "FAILOVER"]) == "Failover"
    error_message = "The Worker reads its state through FAILOVER."
  }
  assert {
    condition     = cloudflare_workers_script.health_failover.migrations.new_sqlite_classes == tolist(["Failover"])
    error_message = "The free plan only has SQLite-backed Durable Objects."
  }
}

run "checks_every_minute" {
  command = plan

  assert {
    condition     = [for s in cloudflare_workers_cron_trigger.health_failover.schedules : s.cron] == ["* * * * *"]
    error_message = "Google should be checked every minute."
  }
}

run "logs_hold_no_urls" {
  command = plan

  assert {
    condition     = cloudflare_workers_script.health_failover.observability.logs.enabled && !cloudflare_workers_script.health_failover.observability.logs.invocation_logs
    error_message = "Invocation logs record each request's URL, sign-in codes included."
  }
  assert {
    condition     = cloudflare_workers_script.health_failover.observability.redact_query_string
    error_message = "Query strings should be redacted."
  }
}

run "origin_has_no_path" {
  command = plan

  variables {
    health_failover = {
      control_subdomain = "failover"
      public_subdomain  = "next"
      google_origin     = "https://google.example.net/"
      azure_app         = "ca-health"
      email_from        = "failover <failover@example.com>"
    }
  }

  expect_failures = [var.health_failover]
}

run "hosts_differ" {
  command = plan

  variables {
    health_failover = {
      control_subdomain = "next"
      public_subdomain  = "next"
      google_origin     = "https://google.example.net"
      azure_app         = "ca-health"
      email_from        = "failover <failover@example.com>"
    }
  }

  expect_failures = [var.health_failover]
}
