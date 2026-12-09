# Matched on content too, since several records can share a name (the apex).
data "cloudflare_dns_records" "adopt" {
  for_each = local.adopt

  zone_id   = data.cloudflare_zone.this.zone_id
  type      = each.value.type
  name      = { exact = each.value.name == "@" ? var.zone_name : "${each.value.name}.${var.zone_name}" }
  content   = { exact = each.value.type == "TXT" ? "\"${each.value.content}\"" : each.value.content }
  max_items = 2
}
