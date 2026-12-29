# The import itself isn't tested: a mocked provider can't import, and
# overriding cloudflare_dns_records' list-nested `result` fails to convert.
mock_provider "cloudflare" {
  mock_data "cloudflare_zone" {
    defaults = {
      zone_id = "0123456789abcdef0123456789abcdef"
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
    azure_origin      = "https://azure.example.net"
    email_from        = "failover <failover@example.com>"
  }
  app_domains    = {}
  resend_domains = {}
  records        = {}
}

run "nothing_to_adopt_without_the_record" {
  command = plan

  # A key to adopt that the configuration doesn't have: the filter must drop
  # it, or local.records[k] fails and the mocked provider is asked to import.
  variables {
    adopt = ["TXT @ google-site-verification"]
  }

  assert {
    condition     = length(local.adopt) == 0
    error_message = "A key in the adopt list that the configuration lacks must plan no import."
  }
}
