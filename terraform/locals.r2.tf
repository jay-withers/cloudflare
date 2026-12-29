locals {
  account_id = data.cloudflare_zone.this.account.id

  # Also in the S3 endpoint's host name.
  backup_jurisdiction = "eu"

  backup_retention_days = {
    "daily/"   = var.backup_daily_retention_days
    "monthly/" = var.backup_monthly_retention_days
  }

  # A day short of the expiry, which a lock would otherwise hold back.
  backup_lock_days = merge([for app in var.locked_backup_apps : {
    for prefix, days in local.backup_retention_days : "${prefix}${app}/" => days - 1
  }]...)
}
