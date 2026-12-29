locals {
  failover_hosts = {
    control = "${var.health_failover.control_subdomain}.${var.zone_name}"
    public  = "${var.health_failover.public_subdomain}.${var.zone_name}"
  }

  failover_script = "${path.module}/workers/health-failover/index.js"
}
