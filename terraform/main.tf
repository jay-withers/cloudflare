# Anything Cloudflare writes for itself (a tunnel's hostname) must stay out of
# here, or the two will fight over it. Names are written in full and TXT values
# quoted, as Cloudflare reports them, or every plan shows a change.
resource "cloudflare_dns_record" "this" {
  for_each = local.records

  zone_id  = data.cloudflare_zone.this.zone_id
  type     = each.value.type
  name     = each.value.name == "@" ? var.zone_name : "${each.value.name}.${var.zone_name}"
  content  = each.value.type == "TXT" ? "\"${each.value.content}\"" : each.value.content
  ttl      = each.value.ttl
  proxied  = try(each.value.proxied, false)
  priority = try(each.value.priority, null)
  comment  = try(each.value.comment, null)
}
