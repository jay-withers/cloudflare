zone_name = "jaywithers.uk"

backup_bucket_name = "jw-app-backups"
locked_backup_apps = ["health"]

# Copied rather than looked up: this root's identity has no Azure access
# beyond its own state.
container_apps_default_domain = "grayglacier-a8990ed5.northeurope.azurecontainerapps.io"
custom_domain_verification_id = "B20B859F5DF077AF458A0B8D5606397C4D84E241792A59395F6A85F2E29E55A9"

health_failover = {
  control_subdomain = "health-failover"
  public_subdomain  = "health"
  google_origin     = "https://health-yiafuzvs7q-ew.a.run.app"
  azure_app         = "ca-health-dev"
  email_from        = "health failover <failover@jaywithers.uk>"
}

# Each also needs a custom domain and certificate in its app repo.
app_domains = {
  career        = "ca-career-dev"
  marketagent   = "ca-marketagent-dev-dashboard"
  observability = "ca-observability-dev"
  support       = "ca-supportagent-dev"
}

resend_domains = {
  "@" = {
    dkim = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCuoAicJE3xaZAzC5zyN7Dl4AO0augGXtbL6s3AiAKzDG+xNhM3EDhA4d98eCN0+LuPieDylq6z81f1SR5hcCX0VnyCxS42QzLtCQ7MyU5rOEanKeKYuMsrA7BiiJKklEnWOO0+gPEgn0fnHqqvZTiK6KgqFV1rVIZ2f0rxHfApCwIDAQAB"
  }
  "career" = {
    dkim = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC2wkB1cReDmfMd9LJQZt8WEuO6J39FSz9uuvhgeJeTtOfLNQti/dMz/29/PAp9eCJ+zRW6sXtAOLU6TBx2zDzPVZUsmjj++d7KT4BcL0YvZkYLQOgxMQ9mZ2EAImE41tWP9WB52tEn69h4+x9O+w7ke9Uf8jCoa3hbb1TOWoIjfQIDAQAB"
  }
  "finances" = {
    dkim = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCbleSeGtwcSteprmh992E6OpUXXP36rcdASXAYopPPkQsIKg+/shHFLRESdA5mlEvMEfh5pKUAsTHkyOrv2N88+YFo4xg9TsSI0arL7iCT5XnlYv8reaW0naCJgaCzDnQwf8tthVnCN+LkcyrTDobXMhZ2cdxPMHEnekAqJqwTkwIDAQAB"
  }
  "health" = {
    dkim = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC+1peG8eyxd4amhE3CO/a1H0thFjU1oL1MY+SJpx7AfStuNsxMVUVg7HszbWuZaTYxmcon/CwdkBwS6tt8zgRBwQ9ap4ShKF9RuBb/MObxOpmniVYHWmPwklrLa9T3OmJ11f6MG0f6zCt9Tsnt+lcVSOfwLJ4DhxZFgyyBAYNqsQIDAQAB"
  }
  "send" = {
    dkim = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC8tdky1KjawpzVmGIXHRxUNsrwUl3Vj4XnJ49AFp6GW1H8WNjoBRLJYFGEy649Pc9/S474E8SaVi9LysSqXjLrGfDwSlIRe1c5SJyppUgM0Ki0m0rJMK7UfnQgv+8RjTocfo2Olwf3mkr4TuO3nH2nScTDWUlXSXrgGjmzH5HBnQIDAQAB"
    # No region in its return path, unlike the others.
    return_path = "rsend.forge.rmta.net"
  }
}

records = {
  # finances, health and gcp-observability run on Cloud Run.
  "CNAME finances" = {
    type    = "CNAME"
    name    = "finances"
    content = "ghs.googlehosted.com"
  }
  "CNAME health" = {
    type    = "CNAME"
    name    = "health"
    content = "ghs.googlehosted.com"
    # The failover Worker's route only sees proxied traffic.
    proxied = true
  }
  "CNAME observability-gcp" = {
    type    = "CNAME"
    name    = "observability-gcp"
    content = "ghs.googlehosted.com"
  }
  # Verifies the domain for Cloud Identity and Search Console (Cloud Run
  # domain mappings need it). Removing it eventually unverifies both.
  "TXT @ google-site-verification" = {
    type    = "TXT"
    name    = "@"
    content = "google-site-verification=Mh1m7tE1D4foWucsVZJfeRIzJmh9GdtbKjaDs6johys"
  }
}
