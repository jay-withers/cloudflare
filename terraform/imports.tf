# Only where the lookup finds exactly one match, so a leftover entry after the
# apply (which finds the managed record itself) never breaks a plan.
import {
  for_each = {
    for k in keys(local.adopt) : k => one(data.cloudflare_dns_records.adopt[k].result).id
    if length(data.cloudflare_dns_records.adopt[k].result) == 1
  }

  to = cloudflare_dns_record.this[each.key]
  id = "${data.cloudflare_zone.this.zone_id}/${each.value}"
}
