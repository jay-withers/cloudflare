# The lifecycle below is the whole retention policy: nothing else deletes from
# this bucket. The jurisdiction can't be changed once the bucket exists, so
# prevent_destroy fails a plan that would replace it.
resource "cloudflare_r2_bucket" "backups" {
  account_id    = local.account_id
  name          = var.backup_bucket_name
  jurisdiction  = local.backup_jurisdiction
  storage_class = "Standard"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_r2_bucket_lifecycle" "backups" {
  account_id   = local.account_id
  bucket_name  = cloudflare_r2_bucket.backups.name
  jurisdiction = cloudflare_r2_bucket.backups.jurisdiction

  rules = [for prefix, days in local.backup_retention_days : {
    id         = "expire-${trimsuffix(prefix, "/")}"
    enabled    = true
    conditions = { prefix = prefix }
    delete_objects_transition = {
      condition = { type = "Age", max_age = days * 86400 }
    }
    abort_multipart_uploads_transition = {
      condition = { type = "Age", max_age = 86400 }
    }
  }]
}

# Until a lock ends, nothing can delete or overwrite the copy, including the
# token the apps share.
resource "cloudflare_r2_bucket_lock" "backups" {
  account_id   = local.account_id
  bucket_name  = cloudflare_r2_bucket.backups.name
  jurisdiction = cloudflare_r2_bucket.backups.jurisdiction

  rules = [for prefix, days in local.backup_lock_days : {
    id        = "lock-${replace(trimsuffix(prefix, "/"), "/", "-")}"
    enabled   = true
    prefix    = prefix
    condition = { type = "Age", max_age_seconds = days * 86400 }
  }]
}
