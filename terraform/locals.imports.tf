locals {
  # A key the configuration lacks is dropped rather than failing, so the
  # tests, whose variables don't produce dev's records, plan no import.
  adopt = {
    for k in var.adopt : k => local.records[k]
    if contains(keys(local.records), k)
  }
}
