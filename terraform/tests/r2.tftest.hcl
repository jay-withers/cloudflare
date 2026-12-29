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
    azure_origin      = "https://azure.example.net"
    email_from        = "failover <failover@example.com>"
  }
}

run "bucket_is_in_the_eu_on_the_zones_account" {
  command = plan

  assert {
    condition     = cloudflare_r2_bucket.backups.account_id == "acc0123456789abcdef0123456789ab"
    error_message = "The bucket should be on the account that owns the zone."
  }
  assert {
    condition     = cloudflare_r2_bucket.backups.jurisdiction == "eu"
    error_message = "Backups must stay in the EU jurisdiction."
  }
  assert {
    condition     = output.backup_bucket.endpoint == "https://acc0123456789abcdef0123456789ab.eu.r2.cloudflarestorage.com"
    error_message = "The endpoint should be the account's EU endpoint."
  }
}

run "daily_and_monthly_expire_on_their_own_clocks" {
  command = plan

  assert {
    condition = {
      for r in cloudflare_r2_bucket_lifecycle.backups.rules :
      r.conditions.prefix => r.delete_objects_transition.condition.max_age
      } == {
      "daily/"   = 30 * 86400
      "monthly/" = 365 * 86400
    }
    error_message = "daily/ should expire after 30 days and monthly/ after 365."
  }
  assert {
    condition     = alltrue([for r in cloudflare_r2_bucket_lifecycle.backups.rules : r.enabled])
    error_message = "Every retention rule should be enabled."
  }
}

run "locks_only_the_listed_apps_and_ends_before_expiry" {
  command = plan

  variables {
    locked_backup_apps = ["health"]
  }

  assert {
    condition = {
      for r in cloudflare_r2_bucket_lock.backups.rules :
      r.prefix => r.condition.max_age_seconds
      } == {
      "daily/health/"   = 29 * 86400
      "monthly/health/" = 364 * 86400
    }
    error_message = "health's copies should be locked until the day before they expire, and no other app's."
  }
  assert {
    condition     = alltrue([for r in cloudflare_r2_bucket_lock.backups.rules : r.enabled && r.condition.type == "Age"])
    error_message = "Every lock should be enabled and last a set time."
  }
  assert {
    condition     = cloudflare_r2_bucket_lock.backups.jurisdiction == "eu"
    error_message = "Without the bucket's jurisdiction the lock is looked for on another bucket."
  }
}

run "locked_app_is_one_folder" {
  command = plan

  variables {
    locked_backup_apps = ["health/"]
  }

  expect_failures = [var.locked_backup_apps]
}

run "monthly_must_outlive_daily" {
  command = plan

  variables {
    backup_daily_retention_days   = 30
    backup_monthly_retention_days = 30
  }

  expect_failures = [var.backup_monthly_retention_days]
}

run "daily_keeps_at_least_a_week" {
  command = plan

  variables {
    backup_daily_retention_days = 6
  }

  expect_failures = [var.backup_daily_retention_days]
}

run "retention_is_whole_days" {
  command = plan

  variables {
    backup_daily_retention_days = 7.5
  }

  expect_failures = [var.backup_daily_retention_days]
}

run "bucket_name_follows_r2_rules" {
  command = plan

  variables {
    backup_bucket_name = "JW_App_Backups"
  }

  expect_failures = [var.backup_bucket_name]
}
