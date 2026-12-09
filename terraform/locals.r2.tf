locals {
  account_id = data.cloudflare_zone.this.account.id

  # Also in the S3 endpoint's host name.
  backup_jurisdiction = "eu"

  backup_retention_days = {
    "daily/"   = var.backup_daily_retention_days
    "monthly/" = var.backup_monthly_retention_days
  }
}
